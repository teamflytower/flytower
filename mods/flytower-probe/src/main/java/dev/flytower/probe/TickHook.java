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
 * Times the server's tick and each world's tick. For each hooked method `m`, the original
 * becomes a private `m$flytower`, and a new `m` with the same signature reads the clock, calls
 * it, and hands the time to a {@link Hooks} consumer. The new method has no branches but one,
 * whose two sides hold the same types, so no stack map needs the game's class hierarchy, and
 * the original's code is copied unchanged.
 *
 * <p>Since Minecraft 26.1 every loader runs the game under Mojang's own names, so these targets
 * fit vanilla, Fabric, Quilt, NeoForge, Paper and Purpur alike.
 */
final class TickHook implements ClassFileTransformer {
    record Target(String owner, String method, String hook) {}

    static final String DESCRIPTOR = "(Ljava/util/function/BooleanSupplier;)V";
    static final Target SERVER = new Target("net/minecraft/server/MinecraftServer", "tickServer", "SERVER");
    static final Target WORLD = new Target("net/minecraft/server/level/ServerLevel", "tick", "WORLD");
    private static final Map<String, Target> TARGETS = Map.of(SERVER.owner, SERVER, WORLD.owner, WORLD);

    static final String SUFFIX = "$flytower";
    private static final String FIELD = "flytower$hook";
    private static final ClassDesc CONSUMER = ClassDesc.of("java.util.function.ObjLongConsumer");
    private static final ClassDesc SYSTEM = ClassDesc.of("java.lang.System");
    private static final ClassDesc CLASS_LOADER = ClassDesc.of("java.lang.ClassLoader");
    private static final ClassDesc FIELD_TYPE = ClassDesc.of("java.lang.reflect.Field");

    /** Hook name to whether it's in place, or why not. */
    final Map<String, String> state = new ConcurrentHashMap<>();

    @Override
    public byte[] transform(
            ClassLoader loader, String name, Class<?> redefined, ProtectionDomain domain, byte[] bytes) {
        Target target = name == null ? null : TARGETS.get(name);
        if (target == null || redefined != null) return null;
        try {
            byte[] out = hook(bytes, target, loader);
            state.put(target.hook, out == null ? "no " + target.method + " method" : "ok");
            return out;
        } catch (Throwable t) {
            // Leave the class as it was: the server runs, just without this figure.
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
                .filter(m -> m.methodName().equalsString(target.method)
                        && m.methodType().equalsString(DESCRIPTOR))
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

        ClassTransform swap = (cb, element) -> {
            if (!(element instanceof MethodModel m)
                    || !m.methodName().equalsString(target.method)
                    || !m.methodType().equalsString(DESCRIPTOR)) {
                cb.with(element);
                return;
            }
            // The original, renamed and private, its code untouched.
            cb.withMethod(renamed, type, hidden, mb -> original.forEach(e -> {
                if (!(e instanceof AccessFlags)) mb.with(e);
            }));
            // In its place, the timed call.
            cb.withMethodBody(target.method, type, flags, code -> timed(code, owner, renamed, type, target));
        };
        ClassTransform field = ClassTransform.endHandler(cb -> cb.withField(
                FIELD, CONSUMER, ClassFile.ACC_PRIVATE | ClassFile.ACC_STATIC | ClassFile.ACC_SYNTHETIC));
        return cf.transformClass(model, swap.andThen(field));
    }

    private static void timed(
            CodeBuilder code, ClassDesc owner, String renamed, MethodTypeDesc type, Target target) {
        var ready = code.newLabel();
        // Look the consumer up once, through the system class loader, which loaded the probe.
        code.getstatic(owner, FIELD, CONSUMER)
                .ifnonnull(ready)
                .ldc(Hooks.class.getName())
                .iconst_1()
                .invokestatic(CLASS_LOADER, "getSystemClassLoader", MethodTypeDesc.of(CLASS_LOADER))
                .invokestatic(ConstantDescs.CD_Class, "forName",
                        MethodTypeDesc.of(ConstantDescs.CD_Class, ConstantDescs.CD_String,
                                ConstantDescs.CD_boolean, CLASS_LOADER))
                .ldc(target.hook)
                .invokevirtual(ConstantDescs.CD_Class, "getField",
                        MethodTypeDesc.of(FIELD_TYPE, ConstantDescs.CD_String))
                .aconst_null()
                .invokevirtual(FIELD_TYPE, "get",
                        MethodTypeDesc.of(ConstantDescs.CD_Object, ConstantDescs.CD_Object))
                .checkcast(CONSUMER)
                .putstatic(owner, FIELD, CONSUMER)
                .labelBinding(ready);
        int start = code.allocateLocal(TypeKind.LONG);
        code.invokestatic(SYSTEM, "nanoTime", MethodTypeDesc.of(ConstantDescs.CD_long))
                .lstore(start)
                .aload(0)
                .aload(1)
                .invokespecial(owner, renamed, type)
                .getstatic(owner, FIELD, CONSUMER)
                .aload(0)
                .invokestatic(SYSTEM, "nanoTime", MethodTypeDesc.of(ConstantDescs.CD_long))
                .lload(start)
                .lsub()
                .invokeinterface(CONSUMER, "accept",
                        MethodTypeDesc.of(ConstantDescs.CD_void, ConstantDescs.CD_Object, ConstantDescs.CD_long))
                .return_();
    }
}
