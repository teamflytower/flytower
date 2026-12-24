package dev.flytower.probe;

import java.io.IOException;
import java.io.InputStream;
import java.lang.instrument.Instrumentation;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.CodeSource;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import jdk.jfr.consumer.RecordedClass;
import jdk.jfr.consumer.RecordedEvent;
import jdk.jfr.consumer.RecordedFrame;
import jdk.jfr.consumer.RecordedStackTrace;
import jdk.jfr.consumer.RecordedThread;
import jdk.jfr.consumer.RecordingFile;

/**
 * Turns a Flight Recorder recording into the summary the panel shows: call trees for a flame
 * graph (every thread, and the server thread during slow ticks only), the busiest methods, where
 * the time went by mod or plugin, tick times over the recording, collections, allocation and
 * lock waits. Run inside the server, so each class is traced to the jar it was loaded from.
 */
final class Report {
    static final int VERSION = 1;
    /** Most nodes a call tree keeps; smaller branches go first. */
    static final int MAX_NODES = 30_000;
    private static final int MAX_NAME = 300;

    /** Fabric and Quilt name a mixin's injected method handler$zzb000$modid$name. */
    private static final Pattern MIXIN = Pattern.compile("^[a-zA-Z]+\\$[a-z]{3}\\d{3}\\$([a-zA-Z0-9_]+)\\$");

    /** Where a frame's code came from. */
    record Source(String name, String kind, String file) {}

    private final Instrumentation inst;
    private final Path serverDir;
    private final long slowNanos;

    private final List<Source> sources = new ArrayList<>();
    private final Map<Source, Integer> sourceIndex = new HashMap<>();
    private final Map<String, Integer> classSource = new HashMap<>();
    private final List<String> frameNames = new ArrayList<>();
    private final List<Integer> frameSources = new ArrayList<>();
    private final Map<String, Integer> frameIndex = new HashMap<>();
    /** The frame keys waiting for a source until the classes are looked up. */
    private final Map<Integer, String[]> pending = new HashMap<>();
    private Map<String, Source> modIds = Map.of();
    private Map<String, Source> jars = Map.of();
    /** The ids of jars that mods carry inside them, with the mod that carries each. */
    private Map<String, Source> nested = Map.of();

    Report(Instrumentation inst, Path serverDir, long slowNanos) {
        this.inst = inst;
        this.serverDir = serverDir;
        this.slowNanos = slowNanos;
    }

    /** One call tree, built a sample at a time. Node 0 is the root. */
    static final class Tree {
        int[] frame = new int[1024];
        int[] parent = new int[1024];
        long[] total = new long[1024];
        long[] self = new long[1024];
        int size = 1;
        private final Map<Long, Integer> children = new HashMap<>();

        Tree() {
            frame[0] = -1;
            parent[0] = -1;
        }

        /** Adds one sample: `stack` from the root down. */
        void add(int[] stack, int length) {
            int node = 0;
            total[0]++;
            for (int i = 0; i < length; i++) {
                long key = ((long) node << 32) | (stack[i] & 0xffffffffL);
                Integer child = children.get(key);
                if (child == null) {
                    child = grow(node, stack[i]);
                    children.put(key, child);
                }
                node = child;
                total[node]++;
            }
            self[node]++;
        }

        private int grow(int parentNode, int frameId) {
            if (size == frame.length) {
                int n = size * 2;
                frame = Arrays.copyOf(frame, n);
                parent = Arrays.copyOf(parent, n);
                total = Arrays.copyOf(total, n);
                self = Arrays.copyOf(self, n);
            }
            frame[size] = frameId;
            parent[size] = parentNode;
            return size++;
        }

        /**
         * The tree as JSON arrays, depth first with the biggest child first, keeping only
         * nodes big enough that at most {@link #MAX_NODES} remain. A parent's total still
         * counts what was dropped.
         */
        void write(Json j, Set<Integer> used) {
            List<List<Integer>> kids = new ArrayList<>(size);
            for (int i = 0; i < size; i++) kids.add(new ArrayList<>());
            for (int i = 1; i < size; i++) kids.get(parent[i]).add(i);
            Comparator<Integer> bigFirst = (a, b) -> Long.compare(total[b], total[a]);
            for (List<Integer> k : kids) k.sort(bigFirst);
            long min = Math.max(1, total[0] / 2000);
            while (count(kids, 0, min) > MAX_NODES) min *= 2;
            List<Integer> order = new ArrayList<>();
            Map<Integer, Integer> renumber = new HashMap<>();
            walk(kids, 0, min, order);
            for (int i = 0; i < order.size(); i++) renumber.put(order.get(i), i);
            j.open();
            j.key("frame").openArray();
            for (int n : order) {
                j.value(frame[n]);
                if (frame[n] >= 0) used.add(frame[n]);
            }
            j.closeArray();
            j.key("parent").openArray();
            for (int n : order) j.value(n == 0 ? -1 : renumber.get(parent[n]));
            j.closeArray();
            j.key("total").openArray();
            for (int n : order) j.value(total[n]);
            j.closeArray();
            j.key("self").openArray();
            for (int n : order) j.value(self[n]);
            j.closeArray();
            j.close();
        }

        private int count(List<List<Integer>> kids, int node, long min) {
            int n = 1;
            for (int k : kids.get(node)) if (total[k] >= min) n += count(kids, k, min);
            return n;
        }

        private void walk(List<List<Integer>> kids, int node, long min, List<Integer> order) {
            // A loop, not recursion all the way down: stacks can be hundreds deep.
            ArrayList<Integer> stack = new ArrayList<>();
            stack.add(node);
            while (!stack.isEmpty()) {
                int n = stack.removeLast();
                order.add(n);
                List<Integer> k = kids.get(n);
                for (int i = k.size() - 1; i >= 0; i--) if (total[k.get(i)] >= min) stack.add(k.get(i));
            }
        }
    }

    /** Counts by key, for the lists. */
    private static final class Tally {
        final Map<String, long[]> by = new HashMap<>();

        void add(String key, long count, long amount) {
            long[] v = by.computeIfAbsent(key, k -> new long[2]);
            v[0] += count;
            v[1] += amount;
        }

        List<Map.Entry<String, long[]>> top(int n) {
            List<Map.Entry<String, long[]>> out = new ArrayList<>(by.entrySet());
            out.sort((a, b) -> Long.compare(b.getValue()[1], a.getValue()[1]));
            return out.subList(0, Math.min(n, out.size()));
        }
    }

    /** Reads the recording and returns the summary as JSON. */
    String read(Path jfr, String id, long startedAt, long seconds) throws IOException {
        scanJars();
        // First the ticks, so each sample can be checked against them.
        List<long[]> ticks = new ArrayList<>();
        long serverThread = -1;
        String serverThreadName = "";
        long gcCount = 0;
        long gcPause = 0;
        long gcLongest = 0;
        Tally collectors = new Tally();
        Tally allocation = new Tally();
        Tally locks = new Tally();
        try (RecordingFile f = new RecordingFile(jfr)) {
            while (f.hasMoreEvents()) {
                RecordedEvent e = f.readEvent();
                switch (e.getEventType().getName()) {
                    case "dev.flytower.ServerTick" -> {
                        long end = nanos(e.getEndTime());
                        long length = e.getLong("tickTime");
                        ticks.add(new long[] {end - length, end, length});
                        RecordedThread t = e.getThread();
                        if (t != null && serverThread < 0) {
                            serverThread = t.getJavaThreadId();
                            serverThreadName = String.valueOf(t.getJavaName());
                        }
                    }
                    case "jdk.GarbageCollection" -> {
                        long pause = e.getDuration("sumOfPauses").toNanos();
                        gcCount++;
                        gcPause += pause;
                        gcLongest = Math.max(gcLongest, e.getDuration("longestPause").toNanos());
                        collectors.add(String.valueOf(e.getString("name")), 1, pause);
                    }
                    case "jdk.ObjectAllocationSample" -> {
                        RecordedClass c = e.getClass("objectClass");
                        if (c != null) allocation.add(typeName(c.getName()), 1, e.getLong("weight"));
                    }
                    case "jdk.JavaMonitorEnter" -> {
                        RecordedClass c = e.getClass("monitorClass");
                        if (c != null) locks.add(typeName(c.getName()), 1, e.getDuration().toNanos());
                    }
                    default -> {
                        // Not used.
                    }
                }
            }
        }
        ticks.sort(Comparator.comparingLong(t -> t[0]));
        long[][] slow = ticks.stream().filter(t -> t[2] >= slowNanos).toArray(long[][]::new);

        Tree all = new Tree();
        Tree slowTree = new Tree();
        Map<String, Integer> threadIds = new HashMap<>();
        Tally threads = new Tally();
        long samples = 0;
        long truncated = 0;
        List<int[]> stacks = new ArrayList<>();
        int[] buf = new int[64];
        try (RecordingFile f = new RecordingFile(jfr)) {
            while (f.hasMoreEvents()) {
                RecordedEvent e = f.readEvent();
                if (!"jdk.ExecutionSample".equals(e.getEventType().getName())) continue;
                RecordedStackTrace st = e.getStackTrace();
                RecordedThread t = e.getThread("sampledThread");
                if (st == null || t == null) continue;
                List<RecordedFrame> frames = st.getFrames();
                if (frames.isEmpty()) continue;
                samples++;
                if (st.isTruncated()) truncated++;
                String threadName = threadName(t);
                threads.add(threadName, 1, 1);
                int threadFrame = threadIds.computeIfAbsent(threadName, n -> frame("thread", n));
                if (buf.length < frames.size() + 1) buf = new int[frames.size() * 2 + 1];
                buf[0] = threadFrame;
                int n = 1;
                for (int i = frames.size() - 1; i >= 0; i--) {
                    RecordedFrame fr = frames.get(i);
                    if (fr.getMethod() == null) continue;
                    buf[n++] = frame(fr.getMethod().getType().getName(), fr.getMethod().getName());
                }
                all.add(buf, n);
                if (t.getJavaThreadId() == serverThread && inside(slow, nanos(e.getStartTime()))) {
                    slowTree.add(buf, n);
                }
                stacks.add(Arrays.copyOfRange(buf, 1, n));
            }
        }
        resolveSources();

        // By source: each sample goes to the first mod or plugin on its stack, from the top
        // (the running method) down, or else to whatever is running.
        long[] sourceSelf = new long[sources.size()];
        long[] sourceTotal = new long[sources.size()];
        Map<Integer, long[]> methods = new HashMap<>();
        Set<Integer> seen = new HashSet<>();
        for (int[] stack : stacks) {
            if (stack.length == 0) continue;
            int owner = -1;
            seen.clear();
            for (int i = stack.length - 1; i >= 0; i--) {
                int src = frameSources.get(stack[i]);
                if (owner < 0 && (sources.get(src).kind().equals("mod") || sources.get(src).kind().equals("plugin"))) {
                    owner = src;
                }
                if (seen.add(-1 - src)) sourceTotal[src]++;
                if (seen.add(stack[i])) methods.computeIfAbsent(stack[i], k -> new long[2])[1]++;
            }
            if (owner < 0) owner = frameSources.get(stack[stack.length - 1]);
            sourceSelf[owner]++;
            methods.computeIfAbsent(stack[stack.length - 1], k -> new long[2])[0]++;
        }

        Json j = new Json().open()
                .field("version", VERSION)
                .field("id", id)
                .field("startedAt", startedAt)
                .field("seconds", seconds)
                .field("samples", samples)
                .field("truncated", truncated)
                .field("intervalMs", 10)
                .field("java", clip(System.getProperty("java.version", "")))
                .field("serverThread", clip(serverThreadName));

        Set<Integer> used = new HashSet<>();
        j.key("trees").open();
        j.key("all");
        all.write(j, used);
        j.key("slow");
        slowTree.write(j, used);
        j.close();

        List<Map.Entry<Integer, long[]>> top = new ArrayList<>(methods.entrySet());
        top.sort((a, b) -> Long.compare(b.getValue()[0], a.getValue()[0]));
        top = top.subList(0, Math.min(100, top.size()));
        j.key("methods").openArray();
        for (Map.Entry<Integer, long[]> m : top) {
            used.add(m.getKey());
            j.open().field("frame", m.getKey()).field("self", m.getValue()[0]).field("total", m.getValue()[1]).close();
        }
        j.closeArray();

        // Frames by their number, null for those nothing above uses, to keep it small.
        j.key("frames").openArray();
        for (int i = 0; i < frameNames.size(); i++) {
            if (!used.contains(i)) {
                j.raw("null");
                continue;
            }
            j.open().field("name", clip(frameNames.get(i))).field("source", frameSources.get(i)).close();
        }
        j.closeArray();

        j.key("sources").openArray();
        for (int i = 0; i < sources.size(); i++) {
            Source s = sources.get(i);
            j.open().field("name", clip(s.name())).field("kind", s.kind()).field("file", clip(s.file()))
                    .field("self", sourceSelf[i]).field("total", sourceTotal[i]).close();
        }
        j.closeArray();

        j.key("threads").openArray();
        for (Map.Entry<String, long[]> t : threads.top(30)) {
            j.open().field("name", clip(t.getKey())).field("samples", t.getValue()[0]).close();
        }
        j.closeArray();

        writeTicks(j, ticks, startedAt, seconds);

        j.key("gc").open()
                .field("count", gcCount)
                .field("pauseMs", ms(gcPause))
                .field("longestMs", ms(gcLongest));
        j.key("collectors").openArray();
        for (Map.Entry<String, long[]> c : collectors.top(8)) {
            j.open().field("name", clip(c.getKey())).field("count", c.getValue()[0]).field("pauseMs", ms(c.getValue()[1])).close();
        }
        j.closeArray().close();

        j.key("allocation").openArray();
        for (Map.Entry<String, long[]> a : allocation.top(30)) {
            j.open().field("class", clip(a.getKey())).field("mb", Recorder.round(a.getValue()[1] / 1048576.0)).close();
        }
        j.closeArray();

        j.key("locks").openArray();
        for (Map.Entry<String, long[]> l : locks.top(20)) {
            j.open().field("class", clip(l.getKey())).field("count", l.getValue()[0]).field("ms", ms(l.getValue()[1])).close();
        }
        j.closeArray();
        return j.close().toString();
    }

    /** Tick times: overall figures, and each second's mean and longest for the chart. */
    private void writeTicks(Json j, List<long[]> ticks, long startedAt, long seconds) {
        long[] lengths = ticks.stream().mapToLong(t -> t[2]).sorted().toArray();
        long slowCount = Arrays.stream(lengths).filter(l -> l >= slowNanos).count();
        int buckets = (int) Math.min(Profiler.MAX_SECONDS + 5, Math.max(1, seconds));
        long[] count = new long[buckets];
        long[] sum = new long[buckets];
        long[] max = new long[buckets];
        long start = startedAt * 1_000_000L;
        for (long[] t : ticks) {
            int b = (int) Math.max(0, Math.min(buckets - 1, (t[1] - start) / Recorder.SECOND));
            count[b]++;
            sum[b] += t[2];
            max[b] = Math.max(max[b], t[2]);
        }
        Recorder.Window w = Recorder.window(lengths, seconds * Recorder.SECOND, seconds * Recorder.SECOND);
        j.key("ticks").open()
                .field("count", lengths.length)
                .field("slow", slowCount)
                .field("slowMs", ms(slowNanos))
                .field("tps", w.tps())
                .field("mean", w.mean())
                .field("median", w.median())
                .field("p95", w.p95())
                .field("max", w.max());
        j.key("perSecond").openArray();
        for (int i = 0; i < buckets; i++) {
            j.open().field("count", count[i]).field("mean", count[i] == 0 ? 0 : ms(sum[i] / count[i])).field("max", ms(max[i])).close();
        }
        j.closeArray().close();
    }

    private static boolean inside(long[][] ticks, long at) {
        int lo = 0;
        int hi = ticks.length - 1;
        while (lo <= hi) {
            int mid = (lo + hi) >>> 1;
            if (ticks[mid][0] > at) hi = mid - 1;
            else if (ticks[mid][1] < at) lo = mid + 1;
            else return true;
        }
        return false;
    }

    private static String threadName(RecordedThread t) {
        String name = t.getJavaName() != null ? t.getJavaName() : t.getOSName();
        // Numbered pools (Worker-Main-3) are one row, not one each.
        String pool = name == null ? "" : name.replaceAll("[-#\\s]\\d+$", "").trim();
        return pool.isEmpty() ? "Thread" : pool;
    }

    /** The frame for a method, by class and method name; its source is found later. */
    private int frame(String type, String method) {
        String key = type + "." + method;
        Integer i = frameIndex.get(key);
        if (i != null) return i;
        int n = frameNames.size();
        // A lambda's class gets a new number each start: Foo$$Lambda.0x0123 reads Foo$$Lambda.
        frameNames.add("thread".equals(type) ? method
                : typeName(type).replaceAll("\\$\\$Lambda[./]0x[0-9a-f]+", "\\$\\$Lambda") + "." + method);
        frameSources.add(-1);
        frameIndex.put(key, n);
        pending.put(n, new String[] {type, method});
        return n;
    }

    /** Finds each frame's source, now that every class is known. */
    private void resolveSources() {
        Set<String> wanted = new HashSet<>();
        for (String[] p : pending.values()) wanted.add(hostClass(p[0]));
        Map<String, Class<?>> loaded = new HashMap<>();
        if (inst != null) {
            for (Class<?> c : inst.getAllLoadedClasses()) {
                String name = c.getName();
                if (wanted.contains(name)) loaded.merge(name, c, (a, b) -> codeSource(a) != null ? a : b);
            }
        }
        for (Map.Entry<Integer, String[]> e : pending.entrySet()) {
            String type = e.getValue()[0];
            String method = e.getValue()[1];
            int src;
            if ("thread".equals(type)) {
                src = source(new Source("Threads", "thread", ""));
            } else {
                Source mixin = mixinSource(method);
                src = mixin != null ? source(mixin) : classSource(hostClass(type), loaded);
            }
            frameSources.set(e.getKey(), src);
        }
        pending.clear();
    }

    /** A mixin's code is its mod's, whichever class it was added to; null if it isn't one. */
    private Source mixinSource(String method) {
        Matcher m = MIXIN.matcher(method);
        if (m.find()) {
            Source s = modIds.get(m.group(1));
            return s != null ? s : new Source(m.group(1), "mod", "");
        }
        // Mods name the methods they add modid$name, like lithium$collect.
        int dollar = method.indexOf('$');
        return dollar > 0 ? modIds.get(method.substring(0, dollar)) : null;
    }

    private int classSource(String type, Map<String, Class<?>> loaded) {
        Integer cached = classSource.get(type);
        if (cached != null) return cached;
        int i = source(sourceOfClass(type, loaded.get(type)));
        classSource.put(type, i);
        return i;
    }

    private Source sourceOfClass(String type, Class<?> c) {
        Source s = byPackage(type);
        if (s == null && c != null) {
            CodeSource cs = codeSource(c);
            if (cs != null && cs.getLocation() != null) s = byLocation(cs.getLocation().toString(), type);
        }
        if (s == null) s = new Source(type.startsWith("net.minecraft.") || type.startsWith("com.mojang.") ? "Minecraft" : "Other", "game", "");
        return s;
    }

    /** Reads the server's mods and plugins, for {@link #sourceOf}. */
    void prepare() {
        scanJars();
    }

    /**
     * A method's source, for the live view. `c` is its class if known; without it a class
     * outside the known packages counts as Minecraft or Other.
     */
    Source sourceOf(String type, String method, Class<?> c) {
        Source mixin = mixinSource(method);
        return mixin != null ? mixin : sourceOfClass(hostClass(type), c);
    }

    /** The loaded classes with these names, the first of each with a code source. */
    Map<String, Class<?>> loaded(Set<String> wanted) {
        Map<String, Class<?>> out = new HashMap<>();
        if (inst == null || wanted.isEmpty()) return out;
        for (Class<?> c : inst.getAllLoadedClasses()) {
            String name = c.getName();
            if (wanted.contains(name)) out.merge(name, c, (a, b) -> codeSource(a) != null ? a : b);
        }
        return out;
    }

    /** Every loaded class a package alone doesn't place: mods', plugins' and libraries'. */
    Map<String, Class<?>> loadedOutsideKnownPackages() {
        Map<String, Class<?>> out = new HashMap<>();
        if (inst == null) return out;
        for (Class<?> c : inst.getAllLoadedClasses()) {
            String name = c.getName();
            if (name.startsWith("[") || byPackage(name) != null) continue;
            out.merge(name, c, (a, b) -> codeSource(a) != null ? a : b);
        }
        return out;
    }

    static String host(String type) {
        return hostClass(type);
    }

    private static CodeSource codeSource(Class<?> c) {
        try {
            return c.getProtectionDomain().getCodeSource();
        } catch (SecurityException e) {
            return null;
        }
    }

    /** What the class's package alone says: the JDK, the game, the loader, or this probe. */
    static Source byPackage(String type) {
        if (type.startsWith("java.") || type.startsWith("javax.") || type.startsWith("jdk.")
                || type.startsWith("sun.") || type.startsWith("com.sun.")) {
            return new Source("Java", "java", "");
        }
        if (type.startsWith("dev.flytower.probe.")) return new Source("Flytower probe", "flytower", "");
        if (type.startsWith("net.minecraft.") || type.startsWith("com.mojang.")) return new Source("Minecraft", "game", "");
        if (type.startsWith("net.fabricmc.")) return new Source("Fabric", "game", "");
        if (type.startsWith("org.quiltmc.")) return new Source("Quilt", "game", "");
        if (type.startsWith("net.neoforged.") || type.startsWith("cpw.mods.")) return new Source("NeoForge", "game", "");
        if (type.startsWith("io.papermc.") || type.startsWith("org.bukkit.") || type.startsWith("org.spigotmc.")
                || type.startsWith("ca.spottedleaf.") || type.startsWith("com.destroystokyo.paper.")
                || type.startsWith("org.purpurmc.")) {
            return new Source("Paper", "game", "");
        }
        return null;
    }

    /** What the jar a class came from says: a mod, a plugin, or a library. */
    Source byLocation(String location, String type) {
        String loc = URLDecoder.decode(location.replace("+", "%2B"), StandardCharsets.UTF_8);
        if (loc.startsWith("jrt:")) return new Source("Java", "java", "");
        for (String folder : new String[] {"mods", "plugins"}) {
            String file = after(loc, serverDir + "/" + folder + "/");
            if (file != null) {
                Source known = jars.get(folder + "/" + file);
                return known != null ? known : new Source(file, folder.equals("mods") ? "mod" : "plugin", folder + "/" + file);
            }
        }
        String jar = loc.replaceAll("[!#].*$", "");
        if (jar.endsWith("/")) jar = jar.substring(0, jar.length() - 1);
        String name = jar.substring(jar.lastIndexOf('/') + 1);
        if (name.isEmpty() || !name.endsWith(".jar")) return null;
        // A jar a mod carries inside it (Fabric unpacks them to .fabric/processedMods) is that
        // mod's, found by the id in the jar's own metadata.
        String path = jar.replaceFirst("^[a-z]+:", "");
        if (path.startsWith(serverDir.toString())) {
            String id = jarMeta(Path.of(path))[0];
            Source parent = id == null ? null : nested.get(id);
            if (parent != null) return parent;
        }
        return new Source(name, "library", "");
    }

    /** The jar's name in `folder` if `loc` is inside it. */
    private static String after(String loc, String folder) {
        int at = loc.indexOf(folder);
        if (at < 0) return null;
        String rest = loc.substring(at + folder.length());
        int end = 0;
        while (end < rest.length() && "/!#%".indexOf(rest.charAt(end)) < 0) end++;
        String file = rest.substring(0, end);
        return file.isEmpty() ? null : file;
    }

    /** Each jar in mods/ and plugins/, with its own name and id where it gives them. */
    private void scanJars() {
        Map<String, Source> ids = new HashMap<>();
        Map<String, Source> files = new HashMap<>();
        Map<String, Source> inner = new HashMap<>();
        for (String folder : new String[] {"mods", "plugins"}) {
            Path dir = serverDir.resolve(folder);
            if (!Files.isDirectory(dir)) continue;
            try (DirectoryStream<Path> stream = Files.newDirectoryStream(dir, "*.jar")) {
                int n = 0;
                for (Path jar : stream) {
                    if (++n > 1000) break;
                    String file = folder + "/" + jar.getFileName();
                    String[] meta = jarMeta(jar);
                    String kind = folder.equals("mods") ? "mod" : "plugin";
                    Source s = new Source(meta[1] != null ? meta[1] : jar.getFileName().toString(), kind, file);
                    files.put(file, s);
                    if (meta[0] != null) ids.putIfAbsent(meta[0], s);
                    for (String id : nestedIds(jar)) inner.putIfAbsent(id, s);
                }
            } catch (IOException | RuntimeException e) {
                // Names fall back to file names.
            }
        }
        modIds = ids;
        jars = files;
        nested = inner;
        for (Map.Entry<String, Source> e : inner.entrySet()) ids.putIfAbsent(e.getKey(), e.getValue());
    }

    /** The mod ids of the jars inside a mod's jar (META-INF/jars for Fabric and Quilt). */
    static List<String> nestedIds(Path jar) {
        List<String> out = new ArrayList<>();
        try (ZipFile zip = new ZipFile(jar.toFile())) {
            var entries = zip.entries();
            int n = 0;
            while (entries.hasMoreElements() && n < 200) {
                ZipEntry e = entries.nextElement();
                if (!e.getName().startsWith("META-INF/jars/") || !e.getName().endsWith(".jar")) continue;
                n++;
                try (var in = new java.util.zip.ZipInputStream(zip.getInputStream(e))) {
                    for (ZipEntry inside; (inside = in.getNextEntry()) != null; ) {
                        if (inside.getName().equals("fabric.mod.json") || inside.getName().equals("quilt.mod.json")) {
                            String id = first(JSON_ID, new String(in.readNBytes(64 * 1024), StandardCharsets.UTF_8));
                            if (id != null) out.add(id);
                            break;
                        }
                    }
                }
            }
        } catch (IOException | RuntimeException e) {
            // Not a jar we can read.
        }
        return out;
    }

    private static final Pattern JSON_ID = Pattern.compile("\"id\"\\s*:\\s*\"([^\"]{1,64})\"");
    private static final Pattern JSON_NAME = Pattern.compile("\"name\"\\s*:\\s*\"([^\"]{1,100})\"");
    private static final Pattern TOML_ID = Pattern.compile("(?m)^\\s*modId\\s*=\\s*\"([^\"]{1,64})\"");
    private static final Pattern TOML_NAME = Pattern.compile("(?m)^\\s*displayName\\s*=\\s*\"([^\"]{1,100})\"");
    private static final Pattern YAML_NAME = Pattern.compile("(?m)^name\\s*:\\s*['\"]?([^'\"\\r\\n]{1,100})");

    /** A mod's id and name from its own metadata, either null if it has none. */
    static String[] jarMeta(Path jar) {
        try (ZipFile zip = new ZipFile(jar.toFile())) {
            String fabric = text(zip, "fabric.mod.json");
            if (fabric == null) fabric = text(zip, "quilt.mod.json");
            if (fabric != null) return new String[] {first(JSON_ID, fabric), first(JSON_NAME, fabric)};
            String toml = text(zip, "META-INF/neoforge.mods.toml");
            if (toml != null) return new String[] {first(TOML_ID, toml), first(TOML_NAME, toml)};
            String yaml = text(zip, "paper-plugin.yml");
            if (yaml == null) yaml = text(zip, "plugin.yml");
            if (yaml != null) return new String[] {null, first(YAML_NAME, yaml)};
        } catch (IOException | RuntimeException e) {
            // Not a jar we can read.
        }
        return new String[] {null, null};
    }

    private static String text(ZipFile zip, String name) throws IOException {
        ZipEntry e = zip.getEntry(name);
        if (e == null) return null;
        try (InputStream in = zip.getInputStream(e)) {
            return new String(in.readNBytes(64 * 1024), StandardCharsets.UTF_8);
        }
    }

    private static String first(Pattern p, String s) {
        Matcher m = p.matcher(s);
        return m.find() ? m.group(1).trim() : null;
    }

    private int source(Source s) {
        return sourceIndex.computeIfAbsent(s, k -> {
            sources.add(k);
            return sources.size() - 1;
        });
    }

    /** A lambda's frames belong to the class it was written in. */
    private static String hostClass(String type) {
        int lambda = type.indexOf("$$Lambda");
        return lambda > 0 ? type.substring(0, lambda) : type;
    }

    /** "[B" as "byte[]", "[Ljava.lang.String;" as "java.lang.String[]". */
    static String typeName(String name) {
        int dims = 0;
        while (dims < name.length() && name.charAt(dims) == '[') dims++;
        if (dims == 0) return name;
        String base = name.substring(dims);
        String type = switch (base) {
            case "B" -> "byte";
            case "C" -> "char";
            case "D" -> "double";
            case "F" -> "float";
            case "I" -> "int";
            case "J" -> "long";
            case "S" -> "short";
            case "Z" -> "boolean";
            default -> base.startsWith("L") && base.endsWith(";") ? base.substring(1, base.length() - 1) : base;
        };
        return type + "[]".repeat(dims);
    }

    private static long nanos(Instant t) {
        return t.getEpochSecond() * 1_000_000_000L + t.getNano();
    }

    private static double ms(long nanos) {
        return Recorder.round(nanos / 1e6);
    }

    private static String clip(String s) {
        String clean = s == null ? "" : s.replaceAll("\\p{Cntrl}", " ");
        return clean.length() <= MAX_NAME ? clean : clean.substring(0, MAX_NAME);
    }

    /** For tests: the sources found so far, in order. */
    List<Source> sources() {
        return List.copyOf(sources);
    }

    /** For tests: frame names by number. */
    Map<Integer, String> frames() {
        Map<Integer, String> out = new LinkedHashMap<>();
        for (int i = 0; i < frameNames.size(); i++) out.put(i, frameNames.get(i));
        return out;
    }
}
