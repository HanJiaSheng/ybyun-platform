from openai import OpenAI

client = OpenAI(
    api_key="replace-with-your-platform-token",
    base_url="http://127.0.0.1:3000/v1",
)

response = client.chat.completions.create(
    model="replace-with-enabled-model",
    messages=[{"role": "user", "content": "你好，请用一句话回复。"}],
)

print(response.choices[0].message.content)

