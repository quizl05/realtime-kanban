import type { LockManagerLike, QueueChannel } from '../offline/op-queue';

/**
 * Web Locks на несколько «вкладок» в одном процессе: замок с одним именем держит один,
 * остальные ждут в порядке запроса. Замок отпускается, когда промис колбэка завершится.
 */
export function createFakeLocks(): LockManagerLike & { holders: () => string[] } {
  const waiting = new Map<string, (() => void)[]>();
  const held = new Set<string>();
  const release = (name: string) => {
    held.delete(name);
    waiting.get(name)?.shift()?.();
  };
  return {
    holders: () => [...held],
    request<T>(name: string, callback: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const run = () => {
          held.add(name);
          Promise.resolve()
            .then(callback)
            .then(resolve, reject)
            .finally(() => release(name));
        };
        if (!held.has(name)) return run();
        const queue = waiting.get(name) ?? [];
        queue.push(run);
        waiting.set(name, queue);
      });
    },
  };
}

/** BroadcastChannel между «вкладками»: сообщение получают все, кроме отправителя */
export function createChannelHub() {
  const members = new Set<{ listeners: Set<() => void> }>();
  return (): QueueChannel => {
    const me = { listeners: new Set<() => void>() };
    members.add(me);
    return {
      post: () => {
        for (const member of members) {
          if (member !== me) for (const listener of member.listeners) listener();
        }
      },
      subscribe(listener) {
        me.listeners.add(listener);
        return () => me.listeners.delete(listener);
      },
      close: () => members.delete(me),
    };
  };
}

/** Часы для пауз перед повтором: запоминают паузы и запускают их по команде */
export function createManualScheduler() {
  const timers: { ms: number; run: () => void; state: 'waiting' | 'cancelled' | 'done' }[] = [];
  return {
    schedule: (run: () => void, ms: number) => {
      const timer = { ms, run, state: 'waiting' as 'waiting' | 'cancelled' | 'done' };
      timers.push(timer);
      return () => {
        if (timer.state === 'waiting') timer.state = 'cancelled';
      };
    },
    /** Все запрошенные паузы по порядку */
    delays: () => timers.map((timer) => timer.ms),
    pending: () => timers.filter((timer) => timer.state === 'waiting').length,
    /** «Прошло время»: запустить ближайшую ждущую паузу */
    runNext() {
      const timer = timers.find((t) => t.state === 'waiting');
      if (!timer) throw new Error('Нет ждущей паузы');
      timer.state = 'done';
      timer.run();
    },
  };
}
