// Worker clock: a hidden document throttles its own timers, a worker's interval keeps running. The engine hangs all timing off these.
setInterval(() => postMessage(Date.now()), 250);
