# Apify Scraping Dashboard

A lightweight web dashboard for running web-scraping and data-extraction tools
through the [Apify](https://apify.com/) and [Firecrawl](https://firecrawl.dev/)
APIs. A small Node.js backend proxies the APIs so your secret keys never reach
the browser, and serves the static dashboard pages.

## Features

The dashboard bundles several scraping "spy" tools, each with its own page:

- **Apify Runner** (`apify-runner.html`) — run any Apify actor and watch its status
- **Run Status** (`run-status.html`) — poll the status / results of an Apify run
- **Firecrawl** (`firecrawl.html`) — scrape and crawl pages via Firecrawl
- **Reddit Trend Finder** (`reddit-trend-finder.html`)
- **LinkedIn Spy** (`linkedin-spy.html`)
- **YouTube Spy** (`youtube-spy.html`)
- **Shopee Spy** (`shopee-spy.html`)

The landing page is `index.html`.

## Setup

This project uses **plain Node.js with no npm dependencies**.

1. Copy the example environment file and fill in your API keys:

   ```sh
   cp .env.example .env
   ```

   ```
   APIFY_TOKEN="your_apify_api_token_here"
   FIRECRAWL_API_KEY="your_firecrawl_api_key_here"
   ```

2. Start the server:

   ```sh
   node serve.mjs
   ```

3. Open the dashboard at <http://localhost:3001>.

## Notes

- `.env` is git-ignored and must never be committed — it holds live API keys.
- The backend (`serve.mjs`) proxies all API calls, keeping your keys server-side.
