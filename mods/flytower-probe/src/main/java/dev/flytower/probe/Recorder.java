package dev.flytower.probe;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.LongSupplier;

/**
 * Keeps each tick's time for the last five minutes. The game's thread writes; the reporter
 * reads a copy. A reading that races a write can be off by one tick, which the figures don't
 * notice, so there are no locks on the game's thread.
 */
final class Recorder {
    static final long SECOND = 1_000_000_000L;
    /** Five minutes of ticks at 20 a second, with room to spare. */
    private static final int SERVER_TICKS = 8192;
    /** A minute of each world's ticks. */
    private static final int WORLD_TICKS = 2048;
    private static final int MAX_WORLDS = 64;
    private static final int MAX_SPIKES = 100;

    /** A tick's end and length, in nanoseconds. */
    static final class Ring {
        final long[] ends;
        final long[] lengths;
        volatile long count;

        Ring(int size) {
            ends = new long[size];
            lengths = new long[size];
        }

        void add(long end, long length) {
            int i = (int) (count % ends.length);
            ends[i] = end;
            lengths[i] = length;
            count = count + 1; // one writer, the game's thread
        }

        /** The lengths of ticks that ended after `since`. */
        long[] since(long since) {
            long n = count;
            int size = (int) Math.min(n, ends.length);
            long[] out = new long[size];
            int k = 0;
            for (long j = n - size; j < n; j++) {
                int i = (int) (j % ends.length);
                if (ends[i] > since) out[k++] = lengths[i];
            }
            return Arrays.copyOf(out, k);
        }
    }

    /**
     * A tick that took too long, when it ended, and the world whose own tick took longest within
     * it (null if no world ticked), with how long that took.
     */
    record Spike(long end, long length, Object world, long worldLength) {}

    private final LongSupplier clock;
    private final long spikeNanos;
    final long started;
    /** When the first server tick began, or -1 before it: start-up isn't ticking time. */
    private volatile long firstTick = -1;
    final Ring server = new Ring(SERVER_TICKS);
    /**
     * Worlds, held weakly so a world a mod unloads can go. The game's world classes don't
     * override equals, so this compares them by identity.
     */
    private final Map<Object, Ring> worlds = new WeakHashMap<>();
    private final ConcurrentLinkedQueue<Spike> spikes = new ConcurrentLinkedQueue<>();
    private final AtomicInteger spikeCount = new AtomicInteger();
    private final TickEvents events = new TickEvents();
    /** The slowest world in the tick under way, and its time. Only the game's thread uses these. */
    private Object slowWorld;
    private long slowWorldNanos;

    Recorder(LongSupplier clock, long spikeNanos) {
        this.clock = clock;
        this.spikeNanos = spikeNanos;
        this.started = clock.getAsLong();
    }

    void serverTick(long nanos) {
        long end = clock.getAsLong();
        if (firstTick < 0) firstTick = end - nanos;
        server.add(end, nanos);
        if (nanos >= spikeNanos && spikeCount.get() < MAX_SPIKES) {
            spikeCount.incrementAndGet();
            spikes.add(new Spike(end, nanos, slowWorld, slowWorldNanos));
        }
        slowWorld = null;
        slowWorldNanos = 0;
        events.tick(nanos);
    }

    void worldTick(Object world, long nanos) {
        long end = clock.getAsLong();
        // Worlds tick inside the server's tick, on the same thread.
        if (nanos > slowWorldNanos) {
            slowWorld = world;
            slowWorldNanos = nanos;
        }
        Ring ring;
        synchronized (worlds) {
            ring = worlds.get(world);
            if (ring == null) {
                if (worlds.size() >= MAX_WORLDS) return;
                ring = new Ring(WORLD_TICKS);
                worlds.put(world, ring);
            }
        }
        ring.add(end, nanos);
    }

    /** How long the server has been ticking, for ticks per second: zero before its first tick. */
    long ticking(long now) {
        long first = firstTick;
        return first < 0 ? 0 : Math.max(0, now - first);
    }

    /** Takes the spikes that ended by `cutoff`, oldest first. */
    List<Spike> takeSpikes(long cutoff) {
        List<Spike> out = new ArrayList<>();
        for (Spike s; (s = spikes.peek()) != null && s.end() <= cutoff; ) out.add(spikes.poll());
        spikeCount.addAndGet(-out.size());
        return out;
    }

    /** Each world seen in the last minute, with its ticks over that minute. */
    Map<Object, long[]> worlds(long now) {
        Map<Object, Ring> copy;
        synchronized (worlds) {
            copy = new IdentityHashMap<>(worlds);
        }
        Map<Object, long[]> out = new LinkedHashMap<>();
        for (Map.Entry<Object, Ring> e : copy.entrySet()) {
            long[] ticks = e.getValue().since(now - 60 * SECOND);
            if (ticks.length > 0) out.put(e.getKey(), ticks);
        }
        return out;
    }

    /** Figures for one window. */
    record Window(int ticks, double tps, double mean, double min, double median, double p95, double p99, double max) {}

    /**
     * The window's figures from its ticks' lengths. Ticks per second counts over the window,
     * or over the time the server has been ticking if that's shorter.
     */
    static Window window(long[] lengths, long windowNanos, long sinceStart) {
        long[] sorted = lengths.clone();
        Arrays.sort(sorted);
        int n = sorted.length;
        double seconds = Math.max(1e-9, Math.min(windowNanos, sinceStart) / (double) SECOND);
        if (n == 0) return new Window(0, 0, 0, 0, 0, 0, 0, 0);
        long sum = 0;
        for (long l : sorted) sum += l;
        return new Window(
                n,
                round(n / seconds),
                ms(sum / (double) n),
                ms(sorted[0]),
                ms(at(sorted, 0.5)),
                ms(at(sorted, 0.95)),
                ms(at(sorted, 0.99)),
                ms(sorted[n - 1]));
    }

    /** The nearest-rank percentile. */
    private static long at(long[] sorted, double p) {
        int rank = (int) Math.ceil(p * sorted.length);
        return sorted[Math.max(0, Math.min(sorted.length - 1, rank - 1))];
    }

    private static double ms(double nanos) {
        return round(nanos / 1_000_000.0);
    }

    static double round(double v) {
        return Math.round(v * 100) / 100.0;
    }
}
