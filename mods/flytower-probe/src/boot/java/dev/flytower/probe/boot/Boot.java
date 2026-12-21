package dev.flytower.probe.boot;

import java.lang.instrument.Instrumentation;

/**
 * Where the JVM starts the probe. Built for Java 8 so any Java can read it: it checks the
 * version before touching the rest of the probe, which needs Java 25, and never lets an error
 * escape, because an agent that throws here stops the server from starting.
 */
public final class Boot {
    private Boot() {}

    public static void premain(String args, Instrumentation inst) {
        try {
            int feature = feature(System.getProperty("java.specification.version", "0"));
            if (feature < 25) {
                System.err.println("[flytower-probe] off: needs Java 25, this is Java " + feature);
                return;
            }
            Class.forName("dev.flytower.probe.Probe")
                    .getMethod("start", String.class, Instrumentation.class)
                    .invoke(null, args, inst);
        } catch (Throwable t) {
            System.err.println("[flytower-probe] off: " + t);
        }
    }

    /** "1.8" is 8, "25" is 25. */
    static int feature(String spec) {
        String s = spec.startsWith("1.") ? spec.substring(2) : spec;
        int dot = s.indexOf('.');
        try {
            return Integer.parseInt(dot < 0 ? s : s.substring(0, dot));
        } catch (NumberFormatException e) {
            return 0;
        }
    }
}
