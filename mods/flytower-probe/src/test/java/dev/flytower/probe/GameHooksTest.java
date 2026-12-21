package dev.flytower.probe;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

class GameHooksTest {
    static byte[] bytes(String name) throws IOException {
        try (InputStream in = GameHooksTest.class.getClassLoader()
                .getResourceAsStream(name.replace('.', '/') + ".class")) {
            assertNotNull(in, name);
            return in.readAllBytes();
        }
    }

    /** Defines the given classes itself, like a mod loader's class loader would. */
    static final class GameLoader extends ClassLoader {
        private final Map<String, byte[]> classes = new HashMap<>();

        GameLoader() {
            super(GameHooksTest.class.getClassLoader());
        }

        GameLoader with(String name, byte[] bytes) {
            classes.put(name, bytes);
            return this;
        }

        @Override
        protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
            synchronized (getClassLoadingLock(name)) {
                Class<?> c = findLoadedClass(name);
                if (c == null && classes.containsKey(name)) {
                    byte[] b = classes.get(name);
                    c = defineClass(name, b, 0, b.length);
                }
                return c != null ? c : super.loadClass(name, resolve);
            }
        }
    }

    private final AtomicLong clock = new AtomicLong(1_000_000_000L);

    @AfterEach
    void forget() {
        Hooks.recorder = null;
    }

    @Test
    void timesTheServerTickThroughTheSubclass() throws Exception {
        String server = "net.minecraft.server.MinecraftServer";
        String dedicated = "net.minecraft.server.dedicated.DedicatedServer";
        GameLoader loader = new GameLoader();
        byte[] hooked = GameHooks.hook(bytes(server), GameHooks.SERVER, loader);
        assertNotNull(hooked);
        loader.with(server, hooked).with(dedicated, bytes(dedicated));
        Recorder recorder = new Recorder(clock::get, Long.MAX_VALUE);
        Hooks.recorder = recorder;

        Object game = loader.loadClass(dedicated).getConstructor().newInstance();
        Method run = game.getClass().getMethod("run", BooleanSupplier.class);
        run.invoke(game, (BooleanSupplier) () -> true);
        run.invoke(game, (BooleanSupplier) () -> false);

        Class<?> base = loader.loadClass(server);
        assertEquals(3, base.getField("ticks").getInt(game), "the original still runs, with its argument");
        assertEquals(2, game.getClass().getField("extra").getInt(game), "the override still runs");
        assertEquals(2, recorder.server.count);
        Method original = base.getDeclaredMethod("tickServer" + GameHooks.SUFFIX, BooleanSupplier.class);
        assertTrue(Modifier.isPrivate(original.getModifiers()));
        assertTrue(Modifier.isProtected(base.getDeclaredMethod("tickServer", BooleanSupplier.class).getModifiers()));
    }

    @Test
    void timesEachWorld() throws Exception {
        String level = "net.minecraft.server.level.ServerLevel";
        GameLoader loader = new GameLoader();
        loader.with(level, GameHooks.hook(bytes(level), GameHooks.WORLD, loader));
        Recorder recorder = new Recorder(clock::get, Long.MAX_VALUE);
        Hooks.recorder = recorder;

        Object world = loader.loadClass(level).getConstructor().newInstance();
        world.getClass().getMethod("tick", BooleanSupplier.class).invoke(world, (BooleanSupplier) () -> true);

        assertEquals(1, world.getClass().getField("ticks").getInt(world));
        Map<Object, long[]> worlds = recorder.worlds(clock.get());
        assertEquals(1, worlds.get(world).length);
    }

    @Test
    void leavesAClassWithoutTheMethodAlone() throws Exception {
        assertNull(GameHooks.hook(bytes("net.minecraft.server.level.ServerLevel"), GameHooks.SERVER, null));
    }

    @Test
    void saysWhatHappenedToEachHook() throws Exception {
        GameHooks hook = new GameHooks();
        assertNull(hook.transform(null, "java/lang/String", null, null, new byte[0]));
        assertNull(hook.transform(null, "net/minecraft/server/MinecraftServer", null, null, new byte[] {1, 2}));
        assertTrue(hook.state.get("SERVER").contains("Exception"), hook.state.toString());
        assertNotNull(hook.transform(null, "net/minecraft/server/level/ServerLevel", null, null,
                bytes("net.minecraft.server.level.ServerLevel")));
        assertEquals("ok", hook.state.get("WORLD"));
    }
}
