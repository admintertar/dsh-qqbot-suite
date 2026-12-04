/** Limit decoded response bytes as they arrive, including chunked responses. */
export async function readLimited(response, limit) {
    if (!response.body)
        throw new Error('服务返回空内容。');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        if (Number(response.headers.get('content-length')) > limit)
            throw new Error('服务响应超过大小限制。');
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            size += value.byteLength;
            if (size > limit)
                throw new Error('服务响应超过大小限制。');
            chunks.push(value);
        }
    }
    catch (error) {
        await reader.cancel().catch(() => { });
        throw error;
    }
    finally {
        reader.releaseLock();
    }
    return Buffer.concat(chunks, size);
}
//# sourceMappingURL=service-http.js.map