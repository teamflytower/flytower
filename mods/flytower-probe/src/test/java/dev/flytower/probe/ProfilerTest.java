package dev.flytower.probe;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class ProfilerTest {
    private static volatile long sink;

    /** Something for the sampler to find. */
    static void busyTick(long nanos) {
        long end = System.nanoTime() + nanos;
        long x = 0;
        while (System.nanoTime() < end) x += Long.numberOfTrailingZeros(x + System.nanoTime());
        sink += x;
    }

    @Test
    void recordsThenWritesTheRecordingAndItsSummary(@TempDir Path dir) throws Exception {
        // The agent makes server folders setgid so files take the panel's group.
        assertEquals(0, new ProcessBuilder("chmod", "2770", dir.toString()).start().waitFor());
        // A recording an earlier probe left readable to its owner only.
        Path older = Files.createDirectories(dir.resolve(Profiler.FOLDER)).resolve("old12345.json");
        Files.writeString(older, "{}");
        Files.setPosixFilePermissions(older, PosixFilePermissions.fromString("rw-------"));
        List<String> sent = new CopyOnWriteArrayList<>();
        Profiler profiler = new Profiler(dir.resolve(Profiler.FOLDER), null, sent::add);
        profiler.command("{\"type\":\"profile\",\"id\":\"abc12345\",\"seconds\":60}");
        assertTrue(profiler.recording());
        assertEquals("{\"type\":\"profile\",\"id\":\"abc12345\",\"state\":\"recording\"}", sent.get(0));

        profiler.command("{\"type\":\"profile\",\"id\":\"zzz12345\",\"seconds\":60}");
        assertEquals("{\"type\":\"profile\",\"id\":\"zzz12345\",\"state\":\"failed\",\"error\":\"Already recording.\"}",
                sent.get(1));

        TickEvents ticks = new TickEvents();
        for (int i = 0; i < 40; i++) {
            long start = System.nanoTime();
            busyTick(i % 10 == 0 ? 80_000_000L : 5_000_000L);
            ticks.tick(System.nanoTime() - start);
        }
        // The live view: what the recording has seen so far, every two seconds.
        long liveBy = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
        while (sent.stream().noneMatch(s -> s.contains("\"profileLive\"") && s.contains("\"count\":40,"))) {
            assertTrue(System.nanoTime() < liveBy, sent.toString());
            Thread.sleep(50);
        }
        String live = sent.stream().filter(s -> s.contains("\"count\":40,")).findFirst().orElseThrow();
        assertTrue(live.startsWith("{\"type\":\"profileLive\",\"id\":\"abc12345\","), live);
        assertTrue(live.contains("\"slow\":4,"), live);
        assertTrue(live.contains("{\"name\":\"Flytower probe\",\"kind\":\"flytower\""), live);
        profiler.command("{\"type\":\"stop\",\"id\":\"abc12345\"}");
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(60);
        while (sent.stream().noneMatch(s -> s.contains("\"done\"") || s.contains("\"failed\",\"error\":\"Couldn't"))) {
            assertTrue(System.nanoTime() < deadline, sent.toString());
            Thread.sleep(50);
        }
        List<String> steps = sent.stream().filter(s -> !s.contains("\"profileLive\"")).toList();
        assertEquals("{\"type\":\"profile\",\"id\":\"abc12345\",\"state\":\"saving\"}", steps.get(2));
        assertEquals("{\"type\":\"profile\",\"id\":\"abc12345\",\"state\":\"done\"}", steps.get(3));
        assertFalse(profiler.recording());

        Path jfr = dir.resolve(Profiler.FOLDER).resolve("abc12345.jfr");
        Path json = dir.resolve(Profiler.FOLDER).resolve("abc12345.json");
        assertTrue(Files.size(jfr) > 0);
        assertEquals("rw-r-----", PosixFilePermissions.toString(Files.getPosixFilePermissions(jfr)));
        assertEquals("rw-r-----", PosixFilePermissions.toString(Files.getPosixFilePermissions(json)));
        assertEquals("rw-r-----", PosixFilePermissions.toString(Files.getPosixFilePermissions(older)));
        int mode = (Integer) Files.getAttribute(dir.resolve(Profiler.FOLDER), "unix:mode");
        assertEquals(02000, mode & 02000, "the folder keeps setgid");
        String summary = Files.readString(json);
        assertTrue(summary.startsWith("{\"version\":1,\"id\":\"abc12345\","), summary.substring(0, 80));
        assertTrue(summary.contains("dev.flytower.probe.ProfilerTest.busyTick"), "the busy method is in the tree");
        assertTrue(summary.contains("{\"name\":\"Flytower probe\",\"kind\":\"flytower\""), "sources by package");
        assertTrue(summary.contains("\"ticks\":{\"count\":40,\"slow\":4,\"slowMs\":50,"), "ticks counted");
        assertFalse(Files.exists(dir.resolve(Profiler.FOLDER).resolve("abc12345.json.tmp")));
    }

    @Test
    void refusesBadCommands(@TempDir Path dir) {
        List<String> sent = new CopyOnWriteArrayList<>();
        Profiler profiler = new Profiler(dir, null, sent::add);
        profiler.command("{\"type\":\"profile\",\"id\":\"../../etc\",\"seconds\":60}");
        profiler.command("{\"type\":\"profile\",\"id\":\"ABC12345\",\"seconds\":60}");
        profiler.command("not json");
        assertTrue(sent.isEmpty(), "ids that aren't the panel's are ignored");
        profiler.command("{\"type\":\"profile\",\"id\":\"abc12345\",\"seconds\":5}");
        assertTrue(sent.get(0).contains("\"failed\""), sent.get(0));
        assertFalse(profiler.recording());
    }

    @Test
    void readsTheAgentsFlatCommands() {
        assertEquals(Map.of("type", "profile", "id", "a\"b", "seconds", "60"),
                Json.flat(" {\"type\" : \"profile\", \"id\":\"a\\\"b\",\"seconds\":60} "));
        assertEquals(Map.of(), Json.flat("{}"));
        assertNull(Json.flat("{\"a\":1"));
        assertNull(Json.flat("{\"a\":[1]}"));
        assertNull(Json.flat("{\"a\":\"\\n\"}"));
        assertNull(Json.flat("{\"a\":1} extra"));
    }

    @Test
    void namesWhereCodeCameFrom() {
        Report r = new Report(null, Path.of("/srv/flytower/servers/survival"), 50_000_000L);
        assertEquals(new Report.Source("Java", "java", ""), Report.byPackage("java.util.HashMap"));
        assertEquals("Minecraft", Report.byPackage("net.minecraft.server.MinecraftServer").name());
        assertEquals("Fabric", Report.byPackage("net.fabricmc.loader.impl.Knot").name());
        assertNull(Report.byPackage("me.jellysquid.mods.lithium.Thing"));
        assertEquals(new Report.Source("lithium-0.15.jar", "mod", "mods/lithium-0.15.jar"),
                r.byLocation("file:/srv/flytower/servers/survival/mods/lithium-0.15.jar", "x"));
        assertEquals(new Report.Source("Essentials.jar", "plugin", "plugins/Essentials.jar"),
                r.byLocation("jar:file:/srv/flytower/servers/survival/plugins/Essentials.jar!/", "x"));
        assertEquals("ferritecore.jar",
                r.byLocation("union:/srv/flytower/servers/survival/mods/ferritecore.jar%23142!/", "x").name());
        assertEquals(new Report.Source("gson-2.11.jar", "library", ""),
                r.byLocation("file:/srv/flytower/servers/survival/libraries/com/google/gson/2.11/gson-2.11.jar", "x"));
        assertEquals("byte[]", Report.typeName("[B"));
        assertEquals("java.lang.String[][]", Report.typeName("[[Ljava.lang.String;"));
    }
}
