package dev.flytower.probe;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.netty.buffer.ByteBuf;
import io.netty.channel.Channel;
import io.netty.channel.ChannelFuture;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelPipeline;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import net.minecraft.network.Connection;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class ProxyTest {
    /** The router's header for a player at 203.0.113.7:51234, as protocol/fixtures has it. */
    private static final byte[] HEADER = HexFormat.of().parseHex(
            "0d0a0d0a000d0a515549540a"   // signature
                    + "21" + "11" + "000c"  // PROXY, TCP over IPv4, 12 bytes
                    + "cb007107" + "7f000001" // from 203.0.113.7 to 127.0.0.1
                    + "c822" + "63dd");     // ports 51234 and 25565
    private static final byte[] HANDSHAKE = {0x10, 0x00, 0x05};

    static final class Context implements ChannelHandlerContext {
        final SocketAddress remote;
        final Connection connection = new Connection();
        boolean closed;

        Context(SocketAddress remote) {
            this.remote = remote;
        }

        @Override
        public Channel channel() {
            return () -> remote;
        }

        @Override
        public ChannelPipeline pipeline() {
            return name -> "packet_handler".equals(name) ? connection : null;
        }

        @Override
        public ChannelFuture close() {
            closed = true;
            return null;
        }
    }

    private static byte[] join(byte[] a, byte[] b) {
        byte[] out = new byte[a.length + b.length];
        System.arraycopy(a, 0, out, 0, a.length);
        System.arraycopy(b, 0, out, a.length, b.length);
        return out;
    }

    private static final InetSocketAddress ROUTER = new InetSocketAddress("127.0.0.1", 40000);

    @TempDir
    Path folder;

    /** A probe in a server the router is in front of. */
    private Proxy routed() {
        try {
            return new Proxy(Files.createFile(folder.resolve(Proxy.MARKER)));
        } catch (java.nio.file.FileAlreadyExistsException e) {
            return new Proxy(folder.resolve(Proxy.MARKER));
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    @Test
    void readsNoHeaderWhenTheRouterIsntInFront() {
        Context ctx = new Context(ROUTER);
        ByteBuf in = new ByteBuf(join(HEADER, HANDSHAKE));
        assertEquals(Proxy.CARRY_ON, new Proxy(folder.resolve(Proxy.MARKER)).firstBytes(ctx, in));
        assertArrayEquals(join(HEADER, HANDSHAKE), in.rest());
        assertNull(ctx.connection.getRemoteAddress());
    }

    @AfterEach
    void forget() {
        Hooks.proxy = null;
    }

    @Test
    void takesTheHeaderOffAndGivesMinecraftThePlayersAddress() {
        Context ctx = new Context(ROUTER);
        ByteBuf in = new ByteBuf(join(HEADER, HANDSHAKE));
        assertEquals(Proxy.CARRY_ON, routed().firstBytes(ctx, in));
        assertArrayEquals(HANDSHAKE, in.rest());
        assertEquals(new InetSocketAddress("203.0.113.7", 51234), ctx.connection.getRemoteAddress());
    }

    @Test
    void waitsForTheRestOfAHeader() {
        Context ctx = new Context(ROUTER);
        assertEquals(Proxy.WAIT, routed().firstBytes(ctx, new ByteBuf(java.util.Arrays.copyOf(HEADER, 20))));
        assertNull(ctx.connection.getRemoteAddress());
    }

    @Test
    void leavesOtherConnectionsAlone() {
        // From elsewhere, even with a header: nobody else may say who they are.
        Context outside = new Context(new InetSocketAddress("198.51.100.1", 40000));
        ByteBuf in = new ByteBuf(join(HEADER, HANDSHAKE));
        assertEquals(Proxy.CARRY_ON, routed().firstBytes(outside, in));
        assertEquals(join(HEADER, HANDSHAKE).length, in.readableBytes());
        assertNull(outside.connection.getRemoteAddress());
        // From here, without one: the panel checking the server.
        Context panel = new Context(ROUTER);
        ByteBuf plain = new ByteBuf(HANDSHAKE);
        assertEquals(Proxy.CARRY_ON, routed().firstBytes(panel, plain));
        assertArrayEquals(HANDSHAKE, plain.rest());
    }

    @Test
    void closesAConnectionWithABrokenHeader() {
        byte[] broken = HEADER.clone();
        broken[12] = 0x31; // version 3
        Context ctx = new Context(ROUTER);
        assertEquals(Proxy.WAIT, routed().firstBytes(ctx, new ByteBuf(broken)));
        assertTrue(ctx.closed);
    }

    @Test
    void theHookedDecoderAsksOnlyUntilItCarriesOn() throws Exception {
        String decoder = "net.minecraft.network.Varint21FrameDecoder";
        GameHooksTest.GameLoader loader = new GameHooksTest.GameLoader();
        byte[] hooked = GameHooks.hook(GameHooksTest.bytes(decoder), GameHooks.PROXY, loader);
        assertNotNull(hooked);
        loader.with(decoder, hooked);
        Hooks.proxy = routed();
        Object frames = loader.loadClass(decoder).getConstructor().newInstance();
        var read = frames.getClass().getMethod("read", ChannelHandlerContext.class, ByteBuf.class, List.class);
        Context ctx = new Context(ROUTER);
        List<Object> out = new ArrayList<>();

        read.invoke(frames, ctx, new ByteBuf(java.util.Arrays.copyOf(HEADER, 10)), out);
        assertTrue(out.isEmpty(), "waits for the whole header");
        read.invoke(frames, ctx, new ByteBuf(join(HEADER, HANDSHAKE)), out);
        assertArrayEquals(HANDSHAKE, (byte[]) out.get(0));
        assertEquals(new InetSocketAddress("203.0.113.7", 51234), ctx.connection.getRemoteAddress());
        // After that, a header-shaped packet is just bytes.
        read.invoke(frames, ctx, new ByteBuf(HEADER), out);
        assertArrayEquals(HEADER, (byte[]) out.get(1));
    }
}
