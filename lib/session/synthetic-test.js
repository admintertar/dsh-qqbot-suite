const syntheticTestAgents = new WeakSet();
const isolatedSyntheticGroups = new Set();
export function beginSyntheticTest(agent) {
    syntheticTestAgents.add(agent);
}
export function isSyntheticTestAgent(agent) {
    return agent !== undefined && syntheticTestAgents.has(agent);
}
export function endSyntheticTest(agent) {
    syntheticTestAgents.delete(agent);
}
export function setSyntheticGroupIngressActive(groupId, active) {
    if (active)
        isolatedSyntheticGroups.add(groupId);
    else
        isolatedSyntheticGroups.delete(groupId);
}
export function isSyntheticGroupIngressActive(groupId) {
    return isolatedSyntheticGroups.has(groupId);
}
//# sourceMappingURL=synthetic-test.js.map