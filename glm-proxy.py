"""
glm-proxy — H200 上 vLLM 前面的薄代理。
- 永远注入实时北京时间(+星期)到 system 消息 → 治"今天几号"和时效性指代。
- model 以 -search 结尾 或 body.web_search===true 时,触发 qnaigc 联网搜索注入。
- model 名改回 glm-5.2 后透传给 vLLM,SSE 流式原样回传。
运行:docker run --network host --entrypoint python ... vllm/vllm-openai:latest proxy.py
"""
import os, json, datetime
import httpx
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse, JSONResponse, PlainTextResponse
import uvicorn

VLLM = os.getenv("VLLM_BASE", "http://127.0.0.1:8000").rstrip("/")
QNAIGC_BASE = os.getenv("QNAIGC_BASE", "https://api.qnaigc.com").rstrip("/")
QNAIGC_KEY = os.getenv("QNAIGC_KEY", "")
PORT = int(os.getenv("PORT", "8001"))
TZ = datetime.timezone(datetime.timedelta(hours=8))
WEEKDAYS = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"]

app = FastAPI(title="glm-proxy")


def now_cn():
    n = datetime.datetime.now(TZ)
    return f"{n.year}年{n.month}月{n.day}日 {WEEKDAYS[n.weekday()]} {n.hour:02d}:{n.minute:02d}"


def last_user_text(messages):
    for m in reversed(messages):
        if m.get("role") == "user":
            c = m.get("content")
            if isinstance(c, str):
                return c.strip()
            if isinstance(c, list):
                return " ".join((x.get("text", "") if isinstance(x, dict) else str(x)) for x in c).strip()
    return ""


async def search_web(query):
    if not QNAIGC_KEY or not query:
        return []
    try:
        async with httpx.AsyncClient(timeout=20) as cx:
            r = await cx.post(
                QNAIGC_BASE + "/v1/search/web",
                headers={"authorization": f"Bearer {QNAIGC_KEY}", "content-type": "application/json"},
                json={"query": query, "max_results": 3, "search_type": "web"},
            )
            j = r.json()
            items = ((j.get("data") or {}).get("results")) or j.get("results") or []
            out = []
            for it in items[:3]:
                t = it.get("content") or it.get("snippet") or ""
                out.append({"title": it.get("title", ""), "url": it.get("url", ""), "content": t[:240]})
            return out
    except Exception as e:
        print("[search] error:", e, flush=True)
        return []


def build_ctx(results):
    if not results:
        return ""
    body = "\n\n".join(f"[{i+1}] {r['title']}\n{r['url']}\n{r['content']}" for i, r in enumerate(results))
    return "以下是实时联网搜索结果,请参考其回答用户的时效性问题:\n" + body


@app.post("/v1/chat/completions")
async def chat(request: Request):
    try:
        body = await request.json()
    except Exception:
        return PlainTextResponse("invalid json", status_code=400)
    messages = list(body.get("messages") or [])
    model = str(body.get("model") or "")
    want_search = (body.get("web_search") is True) or model.endswith("-search")
    parts = [f"当前北京时间:{now_cn()}。"]
    if want_search:
        ctx = build_ctx(await search_web(last_user_text(messages)))
        if ctx:
            parts.append(ctx)
    body["messages"] = [{"role": "system", "content": "\n\n".join(parts)}] + messages
    body["model"] = "glm-5.2"
    body.pop("web_search", None)

    if body.get("stream") is True:
        async def gen():
            try:
                async with httpx.AsyncClient(timeout=None) as cx:
                    async with cx.stream(
                        "POST", VLLM + "/v1/chat/completions",
                        json=body, headers={"content-type": "application/json"},
                    ) as r:
                        async for chunk in r.aiter_raw():
                            yield chunk
            except Exception as e:
                yield f"event: error\ndata: {json.dumps({'error': str(e)})}\n\n".encode()
        return StreamingResponse(gen(), media_type="text/event-stream")

    async with httpx.AsyncClient(timeout=300) as cx:
        r = await cx.post(VLLM + "/v1/chat/completions", json=body, headers={"content-type": "application/json"})
    return PlainTextResponse(r.content, status_code=r.status_code,
                             media_type=r.headers.get("content-type", "application/json"))


@app.get("/v1/models")
async def models():
    return JSONResponse({"object": "list", "data": [
        {"id": "glm-5.2", "object": "model"},
        {"id": "glm-5.2-search", "object": "model"},
    ]})


@app.get("/health")
async def health():
    try:
        with httpx.Client(timeout=10) as cx:
            r = cx.get(VLLM + "/health")
        return JSONResponse({"status": "ok", "vllm": r.status_code})
    except Exception as e:
        return JSONResponse({"status": "error", "error": str(e)}, status_code=502)


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="info")
