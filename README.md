# Flappy Chilku

A browser-based Flappy Bird clone built with Next.js, rendered on an HTML5 canvas, with a real-time global leaderboard powered by Firebase Realtime Database.

## Features

- Canvas-based game with physics (gravity, flap, pipe collision)
- Username entry with local persistence (`localStorage`)
- X Mode with its own leaderboard, meteors, gravity surges and speed bursts
- Global leaderboard — all scores, updated in real time
- Personal best leaderboard — one entry per player (best score only), using Firebase transactions
- Shows your rank among all players after each game
- Mute button, and one pause per game when you leave the tab
- Deployed on Vercel

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router) |
| Language | TypeScript |
| Styling | Tailwind CSS v4 |
| Database | Firebase Realtime Database |
| Deployment | Vercel |

## Getting Started

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

## Firebase Setup

The app reads Firebase config from `app/lib/firebase.ts`. For self-hosting:

1. Update `app/lib/firebase.ts` with your own `firebaseConfig` values.
2. Publish the database rules in `database.rules.json`:

```bash
npx firebase-tools deploy --only database --project your-project-id
```

The rules let anyone read the leaderboards and add a valid score, but not edit or delete existing scores. A player's best score can only go up.

Firebase Realtime Database paths used:

| Path | Purpose |
|---|---|
| `leaderboard` | All submitted scores |
| `leaderboardBestByPlayer` | Best score per unique player (keyed by username) |
| `xmode_leaderboard` | All submitted X Mode scores |
| `xmode_leaderboardBestByPlayer` | Best X Mode score per unique player |

## Scripts

```bash
npm run dev      # Start development server
npm run build    # Production build
npm run start    # Start production server
npm run lint     # Run ESLint
```

## Project Structure

```
app/
  page.tsx              # Root page — mounts the Game component
  layout.tsx            # Root layout
  globals.css           # Global styles
  components/
    Game.tsx            # Game shell: username, leaderboard, score submission
    GameCanvas.tsx      # Canvas renderer and game loop
  lib/
    firebase.ts         # Firebase initialization and DB path constants
    useStoredValue.ts   # localStorage values that are safe to server render
```