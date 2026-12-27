import type { LobeChatDatabase } from '../type';
import { getServerDBInstance } from './web-server';

/**
 * Synchronous legacy database handle with lazy initialization.
 * Property access, not module import, is the point where environment validation occurs.
 * Forward the full object protocol so consumers cannot observe the proxy boundary.
 */
export const serverDB = new Proxy({} as LobeChatDatabase, {
  defineProperty: (_, property, attributes) =>
    Reflect.defineProperty(getServerDBInstance(), property, attributes),
  deleteProperty: (_, property) => Reflect.deleteProperty(getServerDBInstance(), property),
  get: (_, property) => {
    const db = getServerDBInstance();
    const value = Reflect.get(db, property);
    return typeof value === 'function' ? value.bind(db) : value;
  },
  getOwnPropertyDescriptor: (_, property) =>
    Reflect.getOwnPropertyDescriptor(getServerDBInstance(), property),
  getPrototypeOf: () => Reflect.getPrototypeOf(getServerDBInstance()),
  has: (_, property) => Reflect.has(getServerDBInstance(), property),
  ownKeys: () => Reflect.ownKeys(getServerDBInstance()),
  set: (_, property, value) => Reflect.set(getServerDBInstance(), property, value),
  setPrototypeOf: (_, prototype) => Reflect.setPrototypeOf(getServerDBInstance(), prototype),
});
