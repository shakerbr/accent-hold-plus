// Chain-safe wrapper around IBus.InputContext.prototype.process_key_event_async.
// Derived from Accent Hold (d101c/accent-hold, GPL-2.0).
// Kept free of Shell imports so install/remove chaining can be tested with plain gjs.

const CONSUMED = {};

export function installKeyFilter(proto, filter) {
    const origProcess = proto.process_key_event_async;
    const origFinish = proto.process_key_event_async_finish;
    let active = true;

    const wrapProcess = function (...args) {
        const callback = args[args.length - 1];
        if (active && typeof callback === 'function' && filter(args[0], args[1], args[2])) {
            callback(this, CONSUMED);
            return undefined;
        }
        return origProcess.apply(this, args);
    };
    const wrapFinish = function (res) {
        if (res === CONSUMED)
            return true;
        return origFinish.call(this, res);
    };

    proto.process_key_event_async = wrapProcess;
    proto.process_key_event_async_finish = wrapFinish;

    return {
        remove() {
            active = false;
            if (proto.process_key_event_async === wrapProcess)
                proto.process_key_event_async = origProcess;
            if (proto.process_key_event_async_finish === wrapFinish)
                proto.process_key_event_async_finish = origFinish;
        },
    };
}
