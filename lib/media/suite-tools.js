/** Only definitions registered by this copy of the suite may enter its group preset. */
const owned = new WeakSet();
export function suiteTool(definition) {
    owned.add(definition);
    return definition;
}
export function isSuiteTool(definition) {
    return definition !== undefined && owned.has(definition);
}
//# sourceMappingURL=suite-tools.js.map