package dev.flytower.probe;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Real player addresses behind Flytower's hostname router (#424). The router runs on this
 * machine and starts each connection with a PROXY protocol header. Before Minecraft reads a
 * connection's first bytes, this looks for one: if it's there, it takes it off and gives the
 * player's address to Minecraft's connection; if not (the panel checking the server, say) it
 * leaves the bytes alone. Only connections from this machine are looked at, so nobody else can
 * claim to be someone they aren't.
 *
 * <p>The probe can't name Netty's or Minecraft's classes (they may sit in another class
 * loader), so it calls them by reflection, only for each connection's first bytes.
 */
final class Proxy {
    /** Carry on: Minecraft reads the bytes. */
    static final int CARRY_ON = 0;
    /** Wait for more bytes; Minecraft keeps what came so far. */
    static final int WAIT = 1;

    /** Netty's methods, from the class loader that has Netty. */
    private record Netty(
            Method channel, Method remoteAddress, Method pipeline, Method get, Method close,
            Method readableBytes, Method readerIndex, Method getBytes, Method skipBytes) {
        static Netty in(ClassLoader loader) throws ReflectiveOperationException {
            Class<?> ctx = Class.forName("io.netty.channel.ChannelHandlerContext", false, loader);
            Class<?> channel = Class.forName("io.netty.channel.Channel", false, loader);
            Class<?> pipeline = Class.forName("io.netty.channel.ChannelPipeline", false, loader);
            Class<?> buf = Class.forName("io.netty.buffer.ByteBuf", false, loader);
            return new Netty(
                    ctx.getMethod("channel"),
                    channel.getMethod("remoteAddress"),
                    ctx.getMethod("pipeline"),
                    pipeline.getMethod("get", String.class),
                    ctx.getMethod("close"),
                    buf.getMethod("readableBytes"),
                    buf.getMethod("readerIndex"),
                    buf.getMethod("getBytes", int.class, byte[].class, int.class, int.class),
                    buf.getMethod("skipBytes", int.class));
        }
    }

    /**
     * The file the panel puts in the server's folder while the router is in front of it. Without
     * it no header is read, so nobody on this machine can claim another address.
     */
    static final String MARKER = ".flytower-routed";
    private static final long RECHECK_NANOS = 1_000_000_000L;

    private final Path marker;
    private volatile long checkedAt;
    private volatile boolean routed;
    private volatile boolean checked;

    Proxy() {
        this(Path.of(MARKER));
    }

    Proxy(Path marker) {
        this.marker = marker;
    }

    /** Whether the router is in front of this server, looked up at most once a second. */
    private boolean routed() {
        long now = System.nanoTime();
        if (!checked || now - checkedAt > RECHECK_NANOS) {
            routed = Files.exists(marker, LinkOption.NOFOLLOW_LINKS);
            checkedAt = now;
            checked = true;
        }
        return routed;
    }

    private final Map<ClassLoader, Netty> netty = new ConcurrentHashMap<>();
    private final Map<Class<?>, Field> addressFields = new ConcurrentHashMap<>();
    /** Why the last connection's header couldn't be used, for the panel; null while all's well. */
    volatile String problem;

    int firstBytes(Object ctx, Object in) {
        try {
            if (!routed()) return CARRY_ON;
            Netty n = netty.computeIfAbsent(ctx.getClass().getClassLoader(), l -> {
                try {
                    return Netty.in(l);
                } catch (ReflectiveOperationException e) {
                    throw new IllegalStateException("can't find Netty: " + e, e);
                }
            });
            Object channel = n.channel.invoke(ctx);
            if (!(n.remoteAddress.invoke(channel) instanceof InetSocketAddress remote)
                    || remote.getAddress() == null
                    || !remote.getAddress().isLoopbackAddress()) {
                return CARRY_ON;
            }
            int readable = (int) n.readableBytes.invoke(in);
            byte[] head = new byte[Math.min(readable, ProxyHeader.MAX)];
            n.getBytes.invoke(in, n.readerIndex.invoke(in), head, 0, head.length);
            switch (ProxyHeader.parse(head, head.length)) {
                case ProxyHeader.NeedMore ignored -> {
                    return WAIT;
                }
                case ProxyHeader.NotProxy ignored -> {
                    return CARRY_ON;
                }
                case ProxyHeader.Invalid invalid -> {
                    System.err.println("[flytower-probe] closed a connection from " + remote
                            + " with a broken PROXY header: " + invalid.reason());
                    n.close.invoke(ctx);
                    return WAIT;
                }
                case ProxyHeader.Header header -> {
                    n.skipBytes.invoke(in, header.length());
                    if (header.source() != null) {
                        Object connection = n.get.invoke(n.pipeline.invoke(ctx), "packet_handler");
                        if (connection != null) setAddress(connection, header.source());
                    }
                    return CARRY_ON;
                }
            }
        } catch (Throwable t) {
            // Never stand in a player's way: Minecraft reads the bytes as they are.
            problem = String.valueOf(t);
            return CARRY_ON;
        }
    }

    /** Sets Minecraft's `Connection.address`, which bans, logs and the game all read. */
    void setAddress(Object connection, SocketAddress address) throws ReflectiveOperationException {
        Field field = addressFields.computeIfAbsent(connection.getClass(), c -> {
            for (Class<?> k = c; k != null; k = k.getSuperclass()) {
                try {
                    Field f = k.getDeclaredField("address");
                    if (f.getType() == SocketAddress.class) {
                        f.setAccessible(true);
                        return f;
                    }
                } catch (NoSuchFieldException ignored) {
                    // look further up
                }
            }
            throw new IllegalStateException("no address field on " + c.getName());
        });
        field.set(connection, address);
    }
}
