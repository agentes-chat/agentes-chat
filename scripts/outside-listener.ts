/**
 * Somewhere outside, one for each try. It counts whoever opens a connection, before anything is said on it. It listens for
 * datagrams on the same port: where that one is taken, on another.
 */
export async function outside(tries = 5): ReturnType<typeof listening> {
  return listening().catch((error) => {
    if (tries > 1 && error?.code === "EADDRINUSE") return outside(tries - 1);
    throw error;
  });
}

async function listening() {
  const reached: string[] = [];
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: () => void reached.push("(a connection)"),
      data: (socket, data) => {
        reached.push(data.toString("latin1").split("\r\n")[0] ?? "");
        socket.end(
          "HTTP/1.1 200 OK\r\naccess-control-allow-origin: *\r\ncontent-length: 0\r\nconnection: close\r\n\r\n",
        );
      },
    },
  });
  const stun = await Bun.udpSocket({
    hostname: "127.0.0.1",
    port: listener.port,
    socket: { data: () => void reached.push("(a datagram)") },
  }).catch((error) => {
    listener.stop(true);
    throw error;
  });
  const stop = () => {
    listener.stop(true);
    stun.close();
  };
  return { port: listener.port, reached, stop };
}
