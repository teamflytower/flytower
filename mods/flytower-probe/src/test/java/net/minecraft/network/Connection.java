package net.minecraft.network;

import java.net.SocketAddress;

/** Stands in for the game's connection in tests: the same private field. */
public class Connection {
    private SocketAddress address;

    public SocketAddress getRemoteAddress() {
        return address;
    }
}
