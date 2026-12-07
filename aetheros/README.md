# AetherOS

A multi-model AI workspace that runs entirely in your browser. Chat with OpenAI, Anthropic, Gemini, OpenRouter or a local Ollama model from one window, compare answers, route prompts automatically, and track estimated cost.

**Live:** https://hseera.github.io/aetheros/

## Try it
Open the page. With no API keys it runs in **demo mode**, which simulates each provider and is clearly labelled. To use real models, open **Model Hub** and add a key, or start Ollama locally.

## Privacy
- There is no server. Your browser calls the providers directly, so prompts go only to the provider that answers.
- API keys stay in your browser tab by default. If you choose "Remember API keys", they are saved encrypted in this browser.
- Chats, prompts, pins and settings are saved in your browser's storage, unencrypted. You can turn chat saving off and delete everything from inside the app.
- A privacy guard checks prompts for keys, emails, phone and card numbers before they go to a cloud provider.
- Use API keys you can revoke, ideally with spend limits.

## Features
Streaming replies, side-by-side compare, judge panel, editable Auto-Router rules, cheapest-first routing, cost tracking with a spending limit, prompt library, pinned context, file and image attachments, branching conversations, pipelines, benchmark and scoreboard, saved window layouts, and offline install.

## Run locally
```
python3 -m http.server 8000
```
Then open http://localhost:8000/. Installing as an app and offline use need http or https, not a double-clicked file.

## Using Ollama with the hosted page
Start Ollama with `OLLAMA_ORIGINS="https://hseera.github.io"`. This works in Chrome and Edge; Safari and Firefox may block calls from an https page to localhost.

## Files
`index.html` is the whole app. `sw.js`, `manifest.webmanifest` and the icons enable install and offline use.
