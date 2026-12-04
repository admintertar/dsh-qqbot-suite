export const drawingPresets = {
    pipi: { baseUrl: 'https://img.pipiwangcom.com/api/v1', model: 'image-1', size: '1024x1024', protocol: 'images' },
    'volc-plan': { baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3', model: 'doubao-seedream-5.0-pro', size: '2K', protocol: 'images' },
};
export function drawingProviderFor(baseUrl) {
    const base = baseUrl.trim().replace(/\/+$/, '').toLowerCase();
    if (base.startsWith(drawingPresets.pipi.baseUrl))
        return 'pipi';
    if (base.startsWith(drawingPresets['volc-plan'].baseUrl))
        return 'volc-plan';
    return 'custom';
}
//# sourceMappingURL=drawing-providers.js.map