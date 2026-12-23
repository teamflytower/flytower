package dev.flytower.probe;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.Channels;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class ReporterTest {
    private static final long MS = 1_000_000L;

    @Test
    void sendsSummariesAndSpikesToTheSocket(@TempDir Path dir) throws Exception {
        Path socket = dir.resolve("probe.sock");
        AtomicLong clock = new AtomicLong(1_000 * Recorder.SECOND);
        Recorder recorder = new Recorder(clock::get, 100 * MS);
        GcWatch gc = new GcWatch(clock::get);
        Reporter reporter = new Reporter(socket, recorder, gc,
                () -> Map.of("server", "ok"), clock::get, "1.0.0");

        try (ServerSocketChannel server = ServerSocketChannel.open(StandardProtocolFamily.UNIX)) {
            server.bind(UnixDomainSocketAddress.of(socket));
            for (int i = 0; i < 200; i++) {
                clock.addAndGet(50 * MS);
                recorder.serverTick(i == 100 ? 250 * MS : 4 * MS);
                if (i == 100) gc.record(200 * MS);
            }
            reporter.step(); // connects, sends the spike, then the first summary
            try (SocketChannel conn = server.accept()) {
                BufferedReader in = new BufferedReader(
                        new InputStreamReader(Channels.newInputStream(conn), StandardCharsets.UTF_8));
                String spike = in.readLine();
                assertEquals("{\"type\":\"spike\",\"ms\":250,\"gcMs\":200,\"ago\":4950}", spike);
                String summary = in.readLine();
                assertTrue(summary.startsWith(
                        "{\"type\":\"summary\",\"probe\":\"1.0.0\",\"uptime\":10,\"hooks\":{\"server\":\"ok\"},"
                                + "\"windows\":{\"10s\":{\"ticks\":200,\"tps\":20.09,\"mean\":5.23,\"min\":4,"
                                + "\"median\":4,\"p95\":4,\"p99\":4,\"max\":250}"), summary);
                clock.addAndGet(Recorder.SECOND);
                reporter.step();
                clock.addAndGet(9 * Recorder.SECOND);
                reporter.step();
                assertTrue(in.readLine().contains("\"gc\":{\"pauses\":0,"), "each summary counts its own pauses");
                assertTrue(summary.contains("\"worlds\":[]"), summary);
                assertTrue(summary.contains("\"gc\":{\"pauses\":1,\"pauseMs\":200}"), summary);
            }
        }
        assertTrue(Files.exists(socket));
    }

    @Test
    void passesOnWhatTheAgentSends(@TempDir Path dir) throws Exception {
        Path socket = dir.resolve("probe.sock");
        AtomicLong clock = new AtomicLong(1_000 * Recorder.SECOND);
        Recorder recorder = new Recorder(clock::get, 100 * MS);
        Reporter reporter = new Reporter(socket, recorder, new GcWatch(clock::get), Map::of, clock::get, "1.1.0");
        java.util.concurrent.BlockingQueue<String> got = new java.util.concurrent.LinkedBlockingQueue<>();
        reporter.onCommand(got::add);
        try (ServerSocketChannel server = ServerSocketChannel.open(StandardProtocolFamily.UNIX)) {
            server.bind(UnixDomainSocketAddress.of(socket));
            reporter.step();
            try (SocketChannel conn = server.accept()) {
                conn.write(java.nio.ByteBuffer.wrap("{\"type\":\"stop\",\"id\":\"a1\"}\n{\"x\"".getBytes(StandardCharsets.UTF_8)));
                assertEquals("{\"type\":\"stop\",\"id\":\"a1\"}", got.poll(5, java.util.concurrent.TimeUnit.SECONDS));
                conn.write(java.nio.ByteBuffer.wrap(":1}\n".getBytes(StandardCharsets.UTF_8)));
                assertEquals("{\"x\":1}", got.poll(5, java.util.concurrent.TimeUnit.SECONDS), "a line split across reads");
            }
        }
    }

    @Test
    void namesWorldsByTheirDimension() {
        Reporter reporter = new Reporter(Path.of("/nowhere"), new Recorder(() -> 0, 1), new GcWatch(() -> 0),
                Map::of, () -> 0, "dev");
        assertEquals("minecraft:the_nether", reporter.name(new net.minecraft.server.level.ServerLevel()));
        assertEquals("world", reporter.name(new Object()));
    }

    @Test
    void writesJsonSafely() {
        assertEquals("{\"a\":\"q\\\"\\n\\u0001\",\"b\":[1,2.5]}",
                new Json().open().field("a", "q\"\n\u0001").key("b").openArray().value(1).value(2.5)
                        .closeArray().close().toString());
    }
}
