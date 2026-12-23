package dev.flytower.probe;

import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import jdk.jfr.consumer.RecordedEvent;
import jdk.jfr.consumer.RecordedFrame;
import jdk.jfr.consumer.RecordedMethod;
import jdk.jfr.consumer.RecordedStackTrace;
import jdk.jfr.consumer.RecordedThread;
import jdk.jfr.consumer.RecordingStream;

/**
 * What a recording has seen so far, sent every two seconds while it runs: the server
 * thread's ticks, and which mods and parts of the game it was running. Read from a stream of
 * the same events as the recording, so it costs little more than the recording itself.
 */
final class Live implements AutoCloseable {
    static final long EVERY_MS = 2000;
    static final int TOP = 10;
    private static final int MAX_CACHE = 100_000;

    private final Report report;
    private final Consumer<String> out;
    private final String id;
    private final long startedAt;
    private final long slowNanos;
    private final LongSupplier clock;
    private RecordingStream stream;

    private long serverThread = -1;
    private long samples;
    private long ticks;
    private long tickNanos;
    private long maxNanos;
    private long slow;
    private long recentTicks;
    private long recentNanos;
    private long recentMax;
    private long lastSent;
    /** For each source: samples it was on the stack, and samples it was running itself. */
    private final Map<Report.Source, long[]> by = new HashMap<>();
    private final Map<String, Report.Source> cache = new HashMap<>();
    /** Classes by name, null for one that isn't loaded; looked up in batches. */
    private final Map<String, Class<?>> classes = new HashMap<>();
    private final Set<String> missed = new HashSet<>();

    Live(Report report, Consumer<String> out, String id, long startedAt, long slowNanos, LongSupplier clock) {
        this.report = report;
        this.out = out;
        this.id = id;
        this.startedAt = startedAt;
        this.slowNanos = slowNanos;
        this.clock = clock;
        this.lastSent = clock.getAsLong();
    }

    /** Starts streaming; the stream reads on its own thread. */
    void start() {
        report.prepare();
        // Most classes are loaded by now, so most frames find their source straight away.
        classes.putAll(report.loadedOutsideKnownPackages());
        RecordingStream s = new RecordingStream();
        s.enable("jdk.ExecutionSample").withPeriod(Duration.ofMillis(10));
        s.enable("dev.flytower.ServerTick");
        s.setMaxAge(Duration.ofSeconds(10));
        s.onEvent("dev.flytower.ServerTick", this::tick);
        s.onEvent("jdk.ExecutionSample", this::sample);
        s.onFlush(this::flush);
        stream = s;
        s.startAsync();
    }

    @Override
    public void close() {
        if (stream != null) stream.close();
    }

    void tick(RecordedEvent e) {
        RecordedThread t = e.getThread();
        if (t != null && serverThread < 0) serverThread = t.getJavaThreadId();
        long length = e.getLong("tickTime");
        ticks++;
        tickNanos += length;
        maxNanos = Math.max(maxNanos, length);
        if (length >= slowNanos) slow++;
        recentTicks++;
        recentNanos += length;
        recentMax = Math.max(recentMax, length);
    }

    void sample(RecordedEvent e) {
        RecordedThread t = e.getThread("sampledThread");
        if (t == null || serverThread < 0 || t.getJavaThreadId() != serverThread) return;
        RecordedStackTrace st = e.getStackTrace();
        if (st == null) return;
        List<RecordedFrame> frames = st.getFrames();
        if (frames.isEmpty()) return;
        samples++;
        Set<Report.Source> seen = new HashSet<>();
        for (int i = 0; i < frames.size(); i++) {
            RecordedMethod m = frames.get(i).getMethod();
            if (m == null || m.getType() == null) continue;
            Report.Source s = source(m.getType().getName(), m.getName());
            long[] v = by.computeIfAbsent(s, k -> new long[2]);
            if (seen.add(s)) v[0]++;
            if (i == 0) v[1]++;
        }
    }

    private Report.Source source(String type, String method) {
        String key = type + '#' + method;
        Report.Source s = cache.get(key);
        if (s != null) return s;
        String host = Report.host(type);
        if (!classes.containsKey(host) && Report.byPackage(host) == null) {
            // Looked up with the next report; until then, by its package alone.
            missed.add(host);
            return report.sourceOf(type, method, null);
        }
        s = report.sourceOf(type, method, classes.get(host));
        if (cache.size() < MAX_CACHE) cache.put(key, s);
        return s;
    }

    void flush() {
        if (!missed.isEmpty()) {
            Map<String, Class<?>> found = report.loaded(missed);
            for (String name : missed) classes.put(name, found.get(name));
            missed.clear();
        }
        long now = clock.getAsLong();
        if (now - lastSent < EVERY_MS) return;
        lastSent = now;
        out.accept(message(now));
        recentTicks = 0;
        recentNanos = 0;
        recentMax = 0;
    }

    String message(long now) {
        Json j = new Json().open()
                .field("type", "profileLive")
                .field("id", id)
                .field("seconds", Math.max(0, (now - startedAt) / 1000))
                .field("samples", samples);
        j.key("ticks").open()
                .field("count", ticks)
                .field("meanMs", ms(ticks == 0 ? 0 : tickNanos / ticks))
                .field("maxMs", ms(maxNanos))
                .field("slow", slow)
                .field("recentMs", ms(recentTicks == 0 ? 0 : recentNanos / recentTicks))
                .field("recentMaxMs", ms(recentMax))
                .close();
        List<Map.Entry<Report.Source, long[]>> top = new ArrayList<>(by.entrySet());
        top.sort((a, b) -> Long.compare(b.getValue()[0], a.getValue()[0]));
        j.key("sources").openArray();
        for (Map.Entry<Report.Source, long[]> e : top.subList(0, Math.min(TOP, top.size()))) {
            Report.Source s = e.getKey();
            j.open()
                    .field("name", clip(s.name(), 100))
                    .field("kind", clip(s.kind(), 20))
                    .field("stack", percent(e.getValue()[0]))
                    .field("self", percent(e.getValue()[1]))
                    .close();
        }
        j.closeArray();
        return j.close().toString();
    }

    private double percent(long n) {
        return samples == 0 ? 0 : Math.min(100, Math.round(n * 1000.0 / samples) / 10.0);
    }

    private static double ms(long nanos) {
        return Recorder.round(nanos / 1e6);
    }

    private static String clip(String s, int max) {
        String clean = s == null ? "" : s.replaceAll("\\p{Cntrl}", " ");
        return clean.length() <= max ? clean : clean.substring(0, max);
    }
}
