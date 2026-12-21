package io.netty.channel;

import java.net.SocketAddress;

/** Just the part of Netty's interface the probe calls, for tests. */
public interface Channel {
    SocketAddress remoteAddress();
}
