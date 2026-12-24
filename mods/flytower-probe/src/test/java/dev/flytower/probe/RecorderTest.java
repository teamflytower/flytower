package dev.flytower.probe;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

class RecorderTest {
    private static final long MS = 1_000_000L;

    @Test
    void figuresForAWindow() {
        long[] ticks = new long[100];
        for (int i = 0; i < 100; i++) ticks[i] = (100 - i) * MS; // 100 ms down to 1 ms
        Recorder.Window w = Recorder.window(ticks, 10 * Recorder.SECOND, 60 * Recorder.SECOND);
        assertEquals(100, w.ticks());
        assertEquals(10, w.tps());
        assertEquals(50.5, w.mean());
        assertEquals(1, w.min());
        assertEquals(50, w.median());
        assertEquals(95, w.p95());
        assertEquals(99, w.p99());
        assertEquals(100, w.max());
    }

    @Test
    void ticksPerSecondCountFromStartWhenThatsShorter() {
        long[] ticks = new long[40];
        java.util.Arrays.fill(ticks, MS);
        assertEquals(20, Recorder.window(ticks, 60 * Recorder.SECOND, 2 * Recorder.SECOND).tps());
        assertEquals(0, Recorder.window(new long[0], 60 * Recorder.SECOND, Recorder.SECOND).tps());
    }

    @Test
    void startUpIsNotCountedAsTickingTime() {
        AtomicLong clock = new AtomicLong(0);
        Recorder r = new Recorder(clock::get, 100 * MS);
        clock.set(40 * Recorder.SECOND); // 40 s loading the worlds
        assertEquals(0, r.ticking(clock.get()));
        for (int i = 0; i < 400; i++) {
            clock.addAndGet(50 * MS);
            r.serverTick(5 * MS);
        }
        long now = clock.get();
        long up = r.ticking(now);
        // From the start of the first tick, not from when the probe loaded.
        assertEquals(20 * Recorder.SECOND - 45 * MS, up);
        long[] minute = r.server.since(now - 60 * Recorder.SECOND);
        assertEquals(20.05, Recorder.window(minute, 60 * Recorder.SECOND, up).tps());
    }

    @Test
    void keepsOnlyTheWindowAndTheLatestTicks() {
        AtomicLong clock = new AtomicLong(0);
        Recorder r = new Recorder(clock::get, 100 * MS);
        for (int i = 0; i < 10_000; i++) {
            clock.addAndGet(50 * MS);
            r.serverTick(i == 9_999 ? 150 * MS : 5 * MS);
        }
        long now = clock.get();
        assertEquals(200, r.server.since(now - 10 * Recorder.SECOND).length);
        assertEquals(8192, r.server.since(0).length);
        assertEquals(0, r.takeSpikes(now - 1).size(), "a spike waits until its time");
        assertEquals(1, r.takeSpikes(now).size());
        assertEquals(0, r.takeSpikes(now).size());
    }

    @Test
    void aSpikeNamesItsSlowestWorld() {
        AtomicLong clock = new AtomicLong(0);
        Recorder r = new Recorder(clock::get, 100 * MS);
        Object overworld = new Object();
        Object nether = new Object();
        r.worldTick(overworld, 30 * MS);
        r.worldTick(nether, 90 * MS);
        clock.addAndGet(150 * MS);
        r.serverTick(150 * MS);
        r.worldTick(overworld, 1 * MS);
        clock.addAndGet(120 * MS);
        r.serverTick(120 * MS); // a slow tick outside any world
        var spikes = r.takeSpikes(clock.get());
        assertEquals(2, spikes.size());
        assertEquals(nether, spikes.get(0).world());
        assertEquals(90 * MS, spikes.get(0).worldLength());
        assertEquals(overworld, spikes.get(1).world(), "only this tick's worlds count");
        assertEquals(1 * MS, spikes.get(1).worldLength());
    }
}
