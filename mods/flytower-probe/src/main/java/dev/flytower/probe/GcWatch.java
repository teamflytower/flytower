package dev.flytower.probe;

import com.sun.management.GarbageCollectionNotificationInfo;
import java.lang.management.GarbageCollectorMXBean;
import java.lang.management.ManagementFactory;
import java.lang.management.MemoryUsage;
import java.util.function.LongSupplier;
import javax.management.NotificationEmitter;
import javax.management.openmbean.CompositeData;

/**
 * Garbage collection pauses, as the JVM announces them (nothing polls), and the heap. Counts
 * only collectors that stop the game: G1's and ZGC's concurrent work runs beside it.
 */
final class GcWatch {
    private static final int KEEP = 256;

    private final LongSupplier clock;
    private final long[] ends = new long[KEEP];
    private final long[] pauses = new long[KEEP];
    private long count;

    GcWatch(LongSupplier clock) {
        this.clock = clock;
    }

    /** Starts listening. Returns false if this JVM doesn't announce collections. */
    boolean start() {
        boolean any = false;
        for (GarbageCollectorMXBean bean : ManagementFactory.getGarbageCollectorMXBeans()) {
            if (!(bean instanceof NotificationEmitter emitter)) continue;
            emitter.addNotificationListener((n, handback) -> {
                if (!GarbageCollectionNotificationInfo.GARBAGE_COLLECTION_NOTIFICATION.equals(n.getType())) return;
                var info = GarbageCollectionNotificationInfo.from((CompositeData) n.getUserData());
                if (pauses(info.getGcName())) record(info.getGcInfo().getDuration() * 1_000_000L);
            }, null, null);
            any = true;
        }
        return any;
    }

    /** Whether a collector's time is a pause, by its name. */
    static boolean pauses(String name) {
        return !name.contains("Concurrent") && !name.contains("Cycles");
    }

    synchronized void record(long pauseNanos) {
        int i = (int) (count % KEEP);
        ends[i] = clock.getAsLong();
        pauses[i] = pauseNanos;
        count++;
    }

    /** The pauses that ended between `from` and `to`: how many, and their total nanoseconds. */
    synchronized long[] between(long from, long to) {
        long n = 0;
        long total = 0;
        for (long j = Math.max(0, count - KEEP); j < count; j++) {
            int i = (int) (j % KEEP);
            if (ends[i] >= from && ends[i] <= to) {
                n++;
                total += pauses[i];
            }
        }
        return new long[] {n, total};
    }

    /** Heap in use and the most it may grow to, in MB. */
    static long[] heap() {
        MemoryUsage heap = ManagementFactory.getMemoryMXBean().getHeapMemoryUsage();
        long max = heap.getMax() > 0 ? heap.getMax() : heap.getCommitted();
        return new long[] {heap.getUsed() >> 20, max >> 20};
    }
}
