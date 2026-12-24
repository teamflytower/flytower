package dev.flytower.probe;

import java.lang.instrument.Instrumentation;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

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
        GameHooks hook = new GameHooks();
        inst.addTransformer(hook, false);
        Proxy proxy = new Proxy();
        Hooks.proxy = proxy;

        Recorder recorder = new Recorder(System::nanoTime, SPIKE_NANOS);
        Hooks.recorder = recorder;
        GcWatch gc = new GcWatch(System::nanoTime);
        boolean gcOk = gc.start();

        AtomicBoolean loaded = new AtomicBoolean();
        Reporter reporter = new Reporter(Path.of(args.trim()), recorder, gc, () -> {
            // Connections load the frame decoder, but the panel needs to know the hook is in
            // place before the router sends the first header, so load it once the game is up.
            ClassLoader game = hook.game;
            if (game != null && !hook.state.containsKey(GameHooks.PROXY.hook()) && !loaded.getAndSet(true)) {
                try {
                    Class.forName(GameHooks.PROXY.owner().replace('/', '.'), false, game);
                } catch (Throwable t) {
                    hook.state.put(GameHooks.PROXY.hook(), String.valueOf(t));
                }
            }
            Map<String, String> state = new LinkedHashMap<>();
            state.put("server", hook.state.getOrDefault(GameHooks.SERVER.hook(), "waiting"));
            state.put("world", hook.state.getOrDefault(GameHooks.WORLD.hook(), "waiting"));
            String problem = proxy.problem;
            state.put("proxy", problem != null ? problem : hook.state.getOrDefault(GameHooks.PROXY.hook(), "waiting"));
            state.put("gc", gcOk ? "ok" : "not announced by this JVM");
            return state;
        }, System::nanoTime, version == null ? "dev" : version);
        // The profiler (#423) writes into the server's folder, which is where the server runs.
        Profiler profiler = new Profiler(Path.of("").toAbsolutePath().resolve(Profiler.FOLDER), inst, reporter::send);
        reporter.onCommand(profiler::command);
        Thread thread = new Thread(reporter, "flytower-probe");
        thread.setDaemon(true);
        thread.setPriority(Thread.MIN_PRIORITY);
        thread.start();
        System.err.println("[flytower-probe] " + (version == null ? "dev" : version) + " on");
    }
}
