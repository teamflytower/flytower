package dev.flytower.probe;

import java.lang.instrument.Instrumentation;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Starts the probe, from {@code dev.flytower.probe.boot.Boot} once it has checked the Java
 * version. The agent's argument is the socket to report to; Flytower's agent sets it:
 * {@code -javaagent:flytower-probe.jar=/run/flytower-probe/<server>/probe.sock}.
 */
public final class Probe {
    private Probe() {}

    /** A tick this long or longer is a lag spike, reported on its own. */
    static final long SPIKE_NANOS = 100_000_000L;

    public static void start(String args, Instrumentation inst) {
        if (args == null || args.isBlank()) {
            System.err.println("[flytower-probe] off: no socket given");
            return;
        }
        String version = Probe.class.getPackage().getImplementationVersion();
        TickHook hook = new TickHook();
        inst.addTransformer(hook, false);

        Recorder recorder = new Recorder(System::nanoTime, SPIKE_NANOS);
        Hooks.recorder = recorder;
        GcWatch gc = new GcWatch(System::nanoTime);
        boolean gcOk = gc.start();

        Reporter reporter = new Reporter(Path.of(args.trim()), recorder, gc, () -> {
            Map<String, String> state = new LinkedHashMap<>();
            state.put("server", hook.state.getOrDefault(TickHook.SERVER.hook(), "waiting"));
            state.put("world", hook.state.getOrDefault(TickHook.WORLD.hook(), "waiting"));
            state.put("gc", gcOk ? "ok" : "not announced by this JVM");
            return state;
        }, System::nanoTime, version == null ? "dev" : version);
        Thread thread = new Thread(reporter, "flytower-probe");
        thread.setDaemon(true);
        thread.setPriority(Thread.MIN_PRIORITY);
        thread.start();
        System.err.println("[flytower-probe] " + (version == null ? "dev" : version) + " on");
    }
}
