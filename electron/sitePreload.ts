import { contextBridge } from 'electron';

/**
 * Electron can only tell a page "granted" or "denied", so a site nobody has
 * answered yet would read as blocked and never ask. Report it the way Chrome does.
 */
contextBridge.executeInMainWorld({
  func: () => {
    if (!window.isSecureContext) return;
    const undecided = (owner: object | undefined, name: string, value: string) => {
      const property = owner && Object.getOwnPropertyDescriptor(owner, name);
      if (!property?.get) return;
      Object.defineProperty(owner, name, {
        ...property,
        get: new Proxy(property.get, {
          apply: (read, self, args) => {
            const state: unknown = Reflect.apply(read, self, args);
            return state === 'denied' ? value : state;
          },
        }),
      });
    };
    undecided(window.Notification, 'permission', 'default');
    undecided(window.PermissionStatus?.prototype, 'state', 'prompt');
  },
});
