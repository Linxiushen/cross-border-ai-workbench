/** Each adapter instance can open only the native turns that it produced. */
export function createProviderState<T extends object>() {
  const turns = new WeakMap<object, T>();
  return {
    store(turn: T): object {
      const token = Object.freeze({});
      turns.set(token, turn);
      return token;
    },
    read(token: unknown): T | undefined {
      return token !== null && typeof token === 'object' ? turns.get(token) : undefined;
    },
  };
}
