package dev.flytower.probe;

import java.util.function.ObjLongConsumer;

/**
 * What the code added to the game calls. The game's classes may live in a class loader that
 * can't see the probe (each loader has its own), so the added code never names this class in
 * its bytecode: it looks these fields up once, through the system class loader, and from then
 * on calls them as {@link ObjLongConsumer}, a type every class loader shares.
 */
public final class Hooks {
    private Hooks() {}

    /** Set by {@link Probe#start}; until then ticks are ignored. */
    static volatile Recorder recorder;

    /** Each server tick: the server, then how long the tick took in nanoseconds. */
    public static final ObjLongConsumer<Object> SERVER = (server, nanos) -> {
        Recorder r = recorder;
        if (r != null) r.serverTick(nanos);
    };

    /** Each world's tick: the world, then how long it took in nanoseconds. */
    public static final ObjLongConsumer<Object> WORLD = (world, nanos) -> {
        Recorder r = recorder;
        if (r != null) r.worldTick(world, nanos);
    };
}
