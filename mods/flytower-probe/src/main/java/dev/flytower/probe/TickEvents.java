package dev.flytower.probe;

import jdk.jfr.Category;
import jdk.jfr.Description;
import jdk.jfr.Event;
import jdk.jfr.Label;
import jdk.jfr.Name;
import jdk.jfr.Timespan;

/**
 * A Flight Recorder event for each server tick, so a recording (and the profiler to come, #423)
 * can line ticks up with everything else the JVM records. Costs nothing unless a recording
 * asks for it.
 */
final class TickEvents {
    @Name("dev.flytower.ServerTick")
    @Label("Server tick")
    @Category({"Flytower", "Ticks"})
    @Description("One tick of the Minecraft server, timed by flytower-probe")
    static final class ServerTick extends Event {
        @Label("Tick time")
        @Timespan(Timespan.NANOSECONDS)
        long tickTime;
    }

    void tick(long nanos) {
        ServerTick e = new ServerTick();
        if (e.shouldCommit()) {
            e.tickTime = nanos;
            e.commit();
        }
    }
}
