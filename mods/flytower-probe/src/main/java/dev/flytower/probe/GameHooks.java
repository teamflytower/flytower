package dev.flytower.probe;

import java.lang.classfile.AccessFlags;
import java.lang.classfile.ClassFile;
import java.lang.classfile.ClassHierarchyResolver;
import java.lang.classfile.ClassModel;
import java.lang.classfile.ClassTransform;
import java.lang.classfile.CodeBuilder;
import java.lang.classfile.MethodModel;
import java.lang.classfile.TypeKind;
import java.lang.constant.ClassDesc;
import java.lang.constant.ConstantDescs;
import java.lang.constant.MethodTypeDesc;
import java.lang.instrument.ClassFileTransformer;
import java.lang.reflect.AccessFlag;
import java.security.ProtectionDomain;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Hooks the game's methods. For each one, the original becomes a private `m$flytower`, and a new
 * `m` with the same signature calls it with something around it. The new method's branches all
 * join with the same types on both sides, so no stack map needs the game's class hierarchy, and
 * the original's code is copied unchanged.
 *
 * <p>The added code names only types every class loader shares (`java.base`): it finds the
 * {@link Hooks} field it calls through the system class loader, once, and keeps it in a static
 * field of its own. Since Minecraft 26.1 every loader runs the game under Mojang's own names, so
 * these targets fit vanilla, Fabric, Quilt, NeoForge, Paper and Purpur alike.
 */
final class GameHooks implements ClassFileTransformer {
    enum Kind {
        /** Times the call and hands the time to an {@code ObjLongConsumer}. */
        TIMED,
        /**
         * Before a connection's first frames are read, asks a {@code ToIntBiFunction} about the
         * bytes (0 to carry on, anything else to wait for more), until it says carry on once.
         */
        FIRST_BYTES,
    }

    record Target(String owner, String method, String descriptor, String hook, Kind kind) {}

    private static final String TICK = "(Ljava/util/function/BooleanSupplier;)V";
    static final Target SERVER = new Target(
            "net/minecraft/server/MinecraftServer", "tickServer", TICK, "SERVER", Kind.TIMED);
    static final Target WORLD = new Target(
            "net/minecraft/server/level/ServerLevel", "tick", TICK, "WORLD", Kind.TIMED);
    /** Each connection's frame splitter, first in line for the bytes that matter (#424). */
    static final Target PROXY = new Target(
            "net/minecraft/network/Varint21FrameDecoder",
            "decode",
            "(Lio/netty/channel/ChannelHandlerContext;Lio/netty/buffer/ByteBuf;Ljava/util/List;)V",
            "PROXY",
            Kind.FIRST_BYTES);
    static final Map<String, Target> TARGETS = Map.of(
            SERVER.owner, SERVER, WORLD.owner, WORLD, PROXY.owner, PROXY);

    static final String SUFFIX = "$flytower";
    private static final String FIELD = "flytower$hook";
    private static final String DONE = "flytower$done";
    private static final ClassDesc OBJ_LONG = ClassDesc.of("java.util.function.ObjLongConsumer");
    private static final ClassDesc TO_INT = ClassDesc.of("java.util.function.ToIntBiFunction");
    private static final ClassDesc SYSTEM = ClassDesc.of("java.lang.System");
    private static final ClassDesc CLASS_LOADER = ClassDesc.of("java.lang.ClassLoader");
    private static final ClassDesc FIELD_TYPE = ClassDesc.of("java.lang.reflect.Field");

    /** Hook name to whether it's in place (`ok`), or why not. */
    final Map<String, String> state = new ConcurrentHashMap<>();
    /** The class loader that defined the game's server class, once it has. */
    volatile ClassLoader game;

    @Override
    public byte[] transform(
            ClassLoader loader, String name, Class<?> redefined, ProtectionDomain domain, byte[] bytes) {
        Target target = name == null ? null : TARGETS.get(name);
        if (target == null || redefined != null) return null;
        if (target == SERVER) game = loader;
        try {
            byte[] out = hook(bytes, target, loader);
            state.put(target.hook, out == null ? "no " + target.method + " method" : "ok");
            return out;
        } catch (Throwable t) {
            // Leave the class as it was: the server runs, just without this hook.
            state.put(target.hook, String.valueOf(t));
            return null;
        }
    }

    /** The changed class, or null if it has no such method. */
    static byte[] hook(byte[] bytes, Target target, ClassLoader loader) {
        ClassHierarchyResolver resolver = ClassHierarchyResolver.defaultResolver()
                .orElse(ClassHierarchyResolver.ofResourceParsing(
                        loader != null ? loader : ClassLoader.getSystemClassLoader()));
        ClassFile cf = ClassFile.of(ClassFile.ClassHierarchyResolverOption.of(resolver));
        ClassModel model = cf.parse(bytes);
        MethodModel original = model.methods().stream()
                .filter(m -> is(m, target))
                .findFirst()
                .orElse(null);
        if (original == null
                || original.flags().has(AccessFlag.STATIC)
                || original.flags().has(AccessFlag.ABSTRACT)) {
            return null;
        }
        ClassDesc owner = model.thisClass().asSymbol();
        MethodTypeDesc type = original.methodTypeSymbol();
        String renamed = target.method + SUFFIX;
        int flags = original.flags().flagsMask();
        int hidden = (flags & ~(ClassFile.ACC_PUBLIC | ClassFile.ACC_PROTECTED | ClassFile.ACC_FINAL))
                | ClassFile.ACC_PRIVATE
                | ClassFile.ACC_SYNTHETIC;
        ClassDesc hookType = target.kind == Kind.TIMED ? OBJ_LONG : TO_INT;

        ClassTransform swap = (cb, element) -> {
            if (!(element instanceof MethodModel m) || !is(m, target)) {
                cb.with(element);
                return;
            }
            // The original, renamed and private, its code untouched.
            cb.withMethod(renamed, type, hidden, mb -> original.forEach(e -> {
                if (!(e instanceof AccessFlags)) mb.with(e);
            }));
            // In its place, the call with the hook around it.
            cb.withMethodBody(target.method, type, flags, code -> {
                lookUp(code, owner, hookType, target.hook);
                if (target.kind == Kind.TIMED) timed(code, owner, renamed, type);
                else firstBytes(code, owner, renamed, type);
            });
        };
        ClassTransform fields = ClassTransform.endHandler(cb -> {
            cb.withField(FIELD, hookType, ClassFile.ACC_PRIVATE | ClassFile.ACC_STATIC | ClassFile.ACC_SYNTHETIC);
            if (target.kind == Kind.FIRST_BYTES) {
                cb.withField(DONE, ConstantDescs.CD_boolean, ClassFile.ACC_PRIVATE | ClassFile.ACC_SYNTHETIC);
            }
        });
        return cf.transformClass(model, swap.andThen(fields));
    }

    private static boolean is(MethodModel m, Target target) {
        return m.methodName().equalsString(target.method) && m.methodType().equalsString(target.descriptor);
    }

    /** Looks the hook up once, through the system class loader, which loaded the probe. */
    private static void lookUp(CodeBuilder code, ClassDesc owner, ClassDesc type, String hook) {
        var ready = code.newLabel();
        code.getstatic(owner, FIELD, type)
                .ifnonnull(ready)
                .ldc(Hooks.class.getName())
                .iconst_1()
                .invokestatic(CLASS_LOADER, "getSystemClassLoader", MethodTypeDesc.of(CLASS_LOADER))
                .invokestatic(ConstantDescs.CD_Class, "forName",
                        MethodTypeDesc.of(ConstantDescs.CD_Class, ConstantDescs.CD_String,
                                ConstantDescs.CD_boolean, CLASS_LOADER))
                .ldc(hook)
                .invokevirtual(ConstantDescs.CD_Class, "getField",
                        MethodTypeDesc.of(FIELD_TYPE, ConstantDescs.CD_String))
                .aconst_null()
                .invokevirtual(FIELD_TYPE, "get",
                        MethodTypeDesc.of(ConstantDescs.CD_Object, ConstantDescs.CD_Object))
                .checkcast(type)
                .putstatic(owner, FIELD, type)
                .labelBinding(ready);
    }

    /** this.m$flytower(arg) between two clock reads; then hook.accept(this, nanos). */
    private static void timed(CodeBuilder code, ClassDesc owner, String renamed, MethodTypeDesc type) {
        int start = code.allocateLocal(TypeKind.LONG);
        code.invokestatic(SYSTEM, "nanoTime", MethodTypeDesc.of(ConstantDescs.CD_long))
                .lstore(start)
                .aload(0)
                .aload(1)
                .invokespecial(owner, renamed, type)
                .getstatic(owner, FIELD, OBJ_LONG)
                .aload(0)
                .invokestatic(SYSTEM, "nanoTime", MethodTypeDesc.of(ConstantDescs.CD_long))
                .lload(start)
                .lsub()
                .invokeinterface(OBJ_LONG, "accept",
                        MethodTypeDesc.of(ConstantDescs.CD_void, ConstantDescs.CD_Object, ConstantDescs.CD_long))
                .return_();
    }

    /**
     * Until the hook has said carry on once: hook.applyAsInt(ctx, in), returning (to wait for
     * more bytes) unless it gives 0. Then this.m$flytower(ctx, in, out).
     */
    private static void firstBytes(CodeBuilder code, ClassDesc owner, String renamed, MethodTypeDesc type) {
        var carryOn = code.newLabel();
        var call = code.newLabel();
        code.aload(0)
                .getfield(owner, DONE, ConstantDescs.CD_boolean)
                .ifne(call)
                .getstatic(owner, FIELD, TO_INT)
                .aload(1)
                .aload(2)
                .invokeinterface(TO_INT, "applyAsInt",
                        MethodTypeDesc.of(ConstantDescs.CD_int, ConstantDescs.CD_Object, ConstantDescs.CD_Object))
                .ifeq(carryOn)
                .return_()
                .labelBinding(carryOn)
                .aload(0)
                .iconst_1()
                .putfield(owner, DONE, ConstantDescs.CD_boolean)
                .labelBinding(call)
                .aload(0)
                .aload(1)
                .aload(2)
                .aload(3)
                .invokespecial(owner, renamed, type)
                .return_();
    }
}
