package io.netty.channel;

/** Just the part of Netty's interface the probe calls, for tests. */
public interface ChannelHandlerContext {
    Channel channel();

    ChannelPipeline pipeline();

    ChannelFuture close();
}
