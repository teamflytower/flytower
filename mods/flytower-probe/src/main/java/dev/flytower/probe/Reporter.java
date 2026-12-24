package dev.flytower.probe;

import java.io.IOException;
import java.lang.reflect.Method;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Sends the figures to Flytower's agent over the Unix socket it listens on: a summary every
 * ten seconds and each slow tick within a second or so, one JSON object a line. Runs on its own
 * thread; if the agent isn't there, it tries again later and drops what it couldn't send. The
 * agent can send lines back (to start the profiler, #423): a second thread waits for them.
 */
final class Reporter implements Runnable {
    static final int MAX_LINE = 16 * 1024;
    private static final long SUMMARY_EVERY = 10 * Recorder.SECOND;
    private static final long RECONNECT_EVERY = 5 * Recorder.SECOND;
    /** How long a slow tick waits to be sent. */
    private static final long SPIKE_SETTLE = Recorder.SECOND / 2;

    private final Path socket;
    private final Recorder recorder;
    private final GcWatch gc;
    private final Supplier<Map<String, String>> hooks;
    private final LongSupplier clock;
    private final String version;
    private final Map<Object, String> names = new WeakHashMap<>();
    private volatile SocketChannel channel;
    /** What to do with each line the agent sends. */
    private volatile Consumer<String> commands = line -> {};
    private long lastTry = Long.MIN_VALUE / 2;
    private long lastSummary;

    Reporter(Path socket, Recorder recorder, GcWatch gc, Supplier<Map<String, String>> hooks,
            LongSupplier clock, String version) {
        this.socket = socket;
        this.recorder = recorder;
        this.gc = gc;
        this.hooks = hooks;
        this.clock = clock;
        this.version = version;
        this.lastSummary = clock.getAsLong();
    }

    /** Hands each line the agent sends to `fn`, on the thread that reads them. */
    void onCommand(Consumer<String> fn) {
        commands = fn;
    }

    @Override
    public void run() {
        while (!Thread.currentThread().isInterrupted()) {
            try {
                Thread.sleep(1000);
                step();
            } catch (InterruptedException e) {
                return;
            } catch (Throwable t) {
                // Never let the probe's thread die quietly mid-way; try again next second.
                disconnect();
            }
        }
    }

    void step() {
        long now = clock.getAsLong();
        if (channel == null && now - lastTry >= RECONNECT_EVERY) {
            lastTry = now;
            connect();
        }
        // A spike waits a moment, so the collection it may have waited on is announced first.
        for (Recorder.Spike s : recorder.takeSpikes(now - SPIKE_SETTLE)) send(spike(s, now));
        if (now - lastSummary >= SUMMARY_EVERY) {
            send(summary(now, now - lastSummary));
            lastSummary = now;
        }
    }

    String spike(Recorder.Spike s, long now) {
        long[] gcs = gc.between(s.end() - s.length(), s.end() + SPIKE_SETTLE);
        Json j = new Json().open()
                .field("type", "spike")
                .field("ms", Recorder.round(s.length() / 1e6))
                .field("gcMs", Recorder.round(gcs[1] / 1e6))
                .field("ago", (now - s.end()) / 1_000_000);
        if (s.world() != null) {
            j.field("world", clip(name(s.world()), 100)).field("worldMs", Recorder.round(s.worldLength() / 1e6));
        }
        return j.close().toString();
    }

    String summary(long now, long since) {
        Json j = new Json().open()
                .field("type", "summary")
                .field("probe", version)
                .field("uptime", (now - recorder.started) / Recorder.SECOND);
        j.key("hooks").open();
        for (Map.Entry<String, String> h : hooks.get().entrySet()) {
            j.field(h.getKey(), clip(h.getValue(), 200));
        }
        j.close();
        long up = recorder.ticking(now);
        j.key("windows").open();
        window(j, "10s", recorder.server.since(now - 10 * Recorder.SECOND), 10 * Recorder.SECOND, up);
        window(j, "1m", recorder.server.since(now - 60 * Recorder.SECOND), 60 * Recorder.SECOND, up);
        window(j, "5m", recorder.server.since(now - 300 * Recorder.SECOND), 300 * Recorder.SECOND, up);
        j.close();
        j.key("worlds").openArray();
        for (Map.Entry<Object, long[]> w : recorder.worlds(now).entrySet()) {
            j.open().field("name", clip(name(w.getKey()), 100));
            window(j, "1m", w.getValue(), 60 * Recorder.SECOND, up);
            j.close();
        }
        j.closeArray();
        long[] heap = GcWatch.heap();
        j.key("heap").open().field("usedMb", heap[0]).field("maxMb", heap[1]).close();
        long[] gcs = gc.between(now - since, now);
        j.key("gc").open().field("pauses", gcs[0]).field("pauseMs", Recorder.round(gcs[1] / 1e6)).close();
        return j.close().toString();
    }

    private static void window(Json j, String key, long[] ticks, long length, long up) {
        Recorder.Window w = Recorder.window(ticks, length, up);
        j.key(key).open()
                .field("ticks", w.ticks())
                .field("tps", w.tps())
                .field("mean", w.mean())
                .field("min", w.min())
                .field("median", w.median())
                .field("p95", w.p95())
                .field("p99", w.p99())
                .field("max", w.max())
                .close();
    }

    /**
     * A world's name, like "minecraft:overworld", from its dimension key. Read on this thread:
     * the key never changes once the world exists.
     */
    String name(Object world) {
        return names.computeIfAbsent(world, w -> {
            try {
                Method dimension = w.getClass().getMethod("dimension");
                String key = String.valueOf(dimension.invoke(w));
                // ResourceKey[minecraft:dimension / minecraft:overworld]
                int slash = key.lastIndexOf(" / ");
                int end = key.lastIndexOf(']');
                return slash >= 0 && end > slash ? key.substring(slash + 3, end) : key;
            } catch (ReflectiveOperationException | RuntimeException e) {
                return "world";
            }
        });
    }

    private static String clip(String s, int max) {
        return s.length() <= max ? s : s.substring(0, max);
    }

    private void connect() {
        try {
            SocketChannel c = SocketChannel.open(StandardProtocolFamily.UNIX);
            try {
                c.connect(UnixDomainSocketAddress.of(socket));
            } catch (IOException e) {
                c.close();
                throw e;
            }
            channel = c;
            Thread reader = new Thread(() -> read(c), "flytower-probe-commands");
            reader.setDaemon(true);
            reader.setPriority(Thread.MIN_PRIORITY);
            reader.start();
        } catch (IOException | RuntimeException e) {
            channel = null;
        }
    }

    /**
     * Waits for the agent's lines on one connection, until it closes. A line too long to be the
     * agent's ends the connection: the reporter connects again.
     */
    void read(SocketChannel c) {
        ByteBuffer buf = ByteBuffer.allocate(MAX_LINE);
        try {
            while (c.read(buf) >= 0) {
                int end;
                while ((end = newline(buf)) >= 0) {
                    byte[] line = new byte[end];
                    buf.flip();
                    buf.get(line);
                    buf.get(); // the newline
                    buf.compact();
                    try {
                        commands.accept(new String(line, StandardCharsets.UTF_8));
                    } catch (RuntimeException e) {
                        // A bad command mustn't stop the next one.
                    }
                }
                if (!buf.hasRemaining()) break;
            }
        } catch (IOException e) {
            // Closed; the reporter notices on its next send.
        }
        try {
            c.close();
        } catch (IOException ignored) {
            // already gone
        }
    }

    private static int newline(ByteBuffer buf) {
        for (int i = 0; i < buf.position(); i++) if (buf.get(i) == '\n') return i;
        return -1;
    }

    /** Sends one line, from any thread. */
    synchronized void send(String line) {
        SocketChannel c = channel;
        if (c == null) return;
        byte[] bytes = (line + "\n").getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_LINE) return;
        try {
            ByteBuffer buf = ByteBuffer.wrap(bytes);
            while (buf.hasRemaining()) c.write(buf);
        } catch (IOException e) {
            disconnect();
        }
    }

    private synchronized void disconnect() {
        SocketChannel c = channel;
        if (c != null) {
            try {
                c.close();
            } catch (IOException ignored) {
                // already gone
            }
        }
        channel = null;
    }
}
