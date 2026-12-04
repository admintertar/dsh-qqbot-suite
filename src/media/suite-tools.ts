/** Only definitions registered by this copy of the suite may enter its group preset. */
const owned = new WeakSet<object>();

export function suiteTool<T extends object>(definition: T): T {
  owned.add(definition);
  return definition;
}

export function isSuiteTool(definition: object | undefined): boolean {
  return definition !== undefined && owned.has(definition);
}
