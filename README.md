# Pocket RTS

Pocket RTS is a multilingual home for mobile-friendly real-time strategy games you can play with friends.

- [Browse the games](https://pocketrts.com/#games)
- [Explore the open-source tools and try the browser demos](https://pocketrts.com/packages/)

## About the project

This repository brings together the Pocket RTS website and TypeScript tools for building real-time strategy games. The tools help developers set up multiplayer rooms, keep games in sync, reproduce the same results across devices, and move units around grid-based maps.

[Developer documentation](https://github.com/baijunjie/pocketrts/tree/main/docs) covers integration, package behavior, and publishing.

## Local preview

To run the website on your computer, use Node.js 22.22.3 or later in the 22.x series and pnpm 10.33.2.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the local address shown in your terminal.

## Build and verify

```sh
pnpm typecheck
pnpm test
pnpm generate
pnpm check:seo
```

To preview the generated site, run `pnpm preview` with Python 3 installed.

## Search and agent-readable content

The website helps search engines discover all 17 languages and provides text versions of the homepage and package catalog for automated readers.

## GitHub Pages

GitHub Pages hosts the [official website](https://pocketrts.com/). Changes pushed to the main branch are published after the website builds and passes its release checks.
