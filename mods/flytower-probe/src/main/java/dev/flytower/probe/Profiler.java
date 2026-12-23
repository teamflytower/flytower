package dev.flytower.probe;

import java.io.IOException;
import java.lang.instrument.Instrumentation;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.GroupPrincipal;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFileAttributes;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import jdk.jfr.Configuration;
import jdk.jfr.FlightRecorder;
import jdk.jfr.Recording;

/**
 * The profiler (#423): records the server with Java Flight Recorder when the agent asks, then
 * writes the recording and a summary of it ({@link Report}) to {@code .flytower-profiles} in
 * the server's folder, where the panel reads them. One recording at a time. Each step is sent
 * back as a {@code profile} message: recording, saving, then done or failed.
 */
final class Profiler {
    static final String FOLDER = ".flytower-profiles";
    /** The panel makes these; they become file names, so nothing else is accepted. */
    private static final Pattern ID = Pattern.compile("[a-z0-9]{8,32}");
    static final int MIN_SECONDS = 10;
    static final int MAX_SECONDS = 600;

    private final Path dir;
    private final Instrumentation inst;
    private final Consumer<String> out;
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "flytower-profiler");
        t.setDaemon(true);
        t.setPriority(Thread.MIN_PRIORITY);
        return t;
    });

    private Recording recording;
    private Live live;
    private String id;
    private long startedAt;
    private ScheduledFuture<?> timer;

    Profiler(Path dir, Instrumentation inst, Consumer<String> out) {
        this.dir = dir;
        this.inst = inst;
        this.out = out;
    }

    /** A line from the agent: {"type":"profile","id":…,"seconds":…} or {"type":"stop","id":…}. */
    void command(String line) {
        Map<String, String> c = Json.flat(line);
        if (c == null) return;
        String cid = c.getOrDefault("id", "");
        if (!ID.matcher(cid).matches()) return;
        switch (c.getOrDefault("type", "")) {
            case "profile" -> {
                int seconds;
                try {
                    seconds = Integer.parseInt(c.getOrDefault("seconds", ""));
                } catch (NumberFormatException e) {
                    seconds = -1;
                }
                start(cid, seconds);
            }
            case "stop" -> stop(cid);
            default -> {
                // Not for us.
            }
        }
    }

    synchronized void start(String newId, int seconds) {
        if (seconds < MIN_SECONDS || seconds > MAX_SECONDS) {
            failed(newId, "Pick from " + MIN_SECONDS + " seconds to " + MAX_SECONDS / 60 + " minutes.");
            return;
        }
        if (recording != null) {
            failed(newId, "Already recording.");
            return;
        }
        if (!FlightRecorder.isAvailable()) {
            failed(newId, "Flight Recorder isn't available in this Java.");
            return;
        }
        try {
            Map<String, String> settings = new java.util.HashMap<>(Configuration.getConfiguration("default").getSettings());
            // CPU samples every 10 ms, like a profiler, not every 20 ms.
            settings.put("jdk.ExecutionSample#enabled", "true");
            settings.put("jdk.ExecutionSample#period", "10 ms");
            settings.put("jdk.JavaMonitorEnter#threshold", "10 ms");
            settings.put("dev.flytower.ServerTick#enabled", "true");
            Recording r = new Recording(settings);
            r.setName("flytower-" + newId);
            r.setToDisk(true);
            r.setMaxSize(512L * 1024 * 1024);
            r.start();
            recording = r;
            id = newId;
            startedAt = System.currentTimeMillis();
            live = startLive(newId, startedAt);
            timer = worker.schedule(() -> finish(newId), seconds, TimeUnit.SECONDS);
            send(newId, "recording", null);
        } catch (Exception | LinkageError e) {
            failed(newId, "Couldn't start: " + e.getMessage());
        }
    }

    /** The live view; the recording goes on without it if it can't start. */
    private Live startLive(String which, long started) {
        try {
            Live l = new Live(new Report(inst, Path.of("").toAbsolutePath(), Probe.SPIKE_NANOS / 2),
                    out, which, started, Probe.SPIKE_NANOS / 2, System::currentTimeMillis);
            l.start();
            return l;
        } catch (Exception | LinkageError e) {
            System.err.println("[flytower-probe] no live view: " + e);
            return null;
        }
    }

    /** Ends the recording early and saves what it has. */
    synchronized void stop(String which) {
        if (recording == null || !which.equals(id)) return;
        if (timer != null) timer.cancel(false);
        worker.execute(() -> finish(which));
    }

    private void finish(String which) {
        Recording r;
        long started;
        synchronized (this) {
            if (recording == null || !which.equals(id)) return;
            r = recording;
            started = startedAt;
            if (live != null) live.close();
            live = null;
            recording = null;
            id = null;
            timer = null;
        }
        send(which, "saving", null);
        Path jfr = dir.resolve(which + ".jfr");
        Path json = dir.resolve(which + ".json");
        try {
            r.stop();
            // No chmod: that would clear the setgid bit the folder takes from the server's.
            Files.createDirectories(dir);
            r.dump(jfr);
            r.close();
            shareWithPanel(jfr);
            long seconds = Math.max(1, (System.currentTimeMillis() - started + 500) / 1000);
            String summary = new Report(inst, Path.of("").toAbsolutePath(), Probe.SPIKE_NANOS / 2)
                    .read(jfr, which, started, seconds);
            // Written beside it and renamed, so the panel never reads half a summary.
            Path tmp = dir.resolve(which + ".json.tmp");
            Files.writeString(tmp, summary);
            shareWithPanel(tmp);
            Files.move(tmp, json, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            shareOlder();
            send(which, "done", null);
        } catch (Exception | OutOfMemoryError e) {
            r.close();
            try {
                Files.deleteIfExists(dir.resolve(which + ".json.tmp"));
                // Without a summary the panel can't list or delete it.
                Files.deleteIfExists(jfr);
            } catch (IOException ignored) {
                // nothing more to do
            }
            failed(which, "Couldn't save: " + e);
        }
    }

    /**
     * Java writes recordings readable by their owner only; the panel reads them as the group.
     * The group is the server folder's (the panel's), set outright so a file is readable even
     * where the folder lost its setgid bit, as an earlier probe's chmod did.
     */
    private void shareWithPanel(Path file) {
        try {
            GroupPrincipal group = Files.readAttributes(dir.getParent(), PosixFileAttributes.class,
                    LinkOption.NOFOLLOW_LINKS).group();
            Files.getFileAttributeView(file, PosixFileAttributeView.class, LinkOption.NOFOLLOW_LINKS)
                    .setGroup(group);
        } catch (UnsupportedOperationException | IOException | NullPointerException e) {
            // Not a POSIX file system, or not a group we're in: leave it.
        }
        try {
            Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rw-r-----"));
        } catch (UnsupportedOperationException | IOException e) {
            // Not a POSIX file system: leave it.
        }
    }

    /** Puts right recordings an earlier probe left unreadable to the panel. */
    private void shareOlder() {
        try (DirectoryStream<Path> files = Files.newDirectoryStream(dir, "*.{json,jfr}")) {
            for (Path f : files) {
                if (Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)) shareWithPanel(f);
            }
        } catch (IOException e) {
            // Nothing to put right.
        }
    }

    private void failed(String which, String error) {
        send(which, "failed", error);
    }

    private void send(String which, String state, String error) {
        Json j = new Json().open().field("type", "profile").field("id", which).field("state", state);
        if (error != null) {
            String clean = error.replaceAll("\\p{Cntrl}", " ");
            j.field("error", clean.length() > 200 ? clean.substring(0, 200) : clean);
        }
        out.accept(j.close().toString());
    }

    /** For tests: whether a recording is running. */
    synchronized boolean recording() {
        return recording != null;
    }
}
