package io.netty.channel;

/** Just the part of Netty's interface the probe calls, for tests. */
public interface ChannelPipeline {
    Object get(String name);
}
