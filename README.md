# EcoCollect Backend

Express and Mongoose API for EcoCollect.

## Requirements

- Node.js 22
- MongoDB
- Stripe test-mode credentials
- Optional Cloudinary and Gemini credentials for uploads and AI chat

## Setup

```bash
npm install
cp .env.example .env
npm run dev
```

The API runs at `http://localhost:5000`.

## Environment

See `.env.example`. Never commit `.env` or credentials.

## Commands

```bash
npm run build
npm test
npm run seed:centers
npm start
```
