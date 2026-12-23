# EcoCollect Backend

REST API for **EcoCollect**, a Smart Waste Collection & Recycling Platform.
The backend owns authentication verification, role-based access, database
operations, fee calculation, Stripe payments, uploads, notifications, AI chat,
and the complete waste collection workflow.

**Live API:** https://swcrp-server-xi.vercel.app  
**Frontend repository:** https://github.com/furkanahmed/swcrp

---

## Features

- MongoDB/Mongoose data models and server-side validation
- Better Auth JWT verification through remote JWKS
- Database-backed Admin, Operator, and Customer role checks
- Resource ownership and operator-assignment protection
- Waste category and service area management
- Collection request approval, rejection, scheduling, collection, and cancellation
- Final fee calculation and recycling record management
- Stripe Checkout, server-side verification, and signed webhooks
- Cloudinary image uploads
- In-app notifications
- Gemini-powered customer waste management assistant

## Tech Stack

- Node.js 22
- TypeScript
- Express 5
- Mongoose 9 and MongoDB
- Better Auth JWT verification with `jose`
- Stripe
- Cloudinary
- Google Gemini API
- MongoDB Atlas-compatible deployment

## Project Structure

```text
backend/
├── src/config/       # Database, Cloudinary, and Stripe configuration
├── src/middleware/   # Authentication and role authorization
├── src/models/       # Mongoose models
├── src/routes/       # Public and role-protected API routes
├── src/services/     # AI and payment service logic
├── src/utils/        # Validation, fee, payment, upload, and notification helpers
├── src/scripts/      # Recycling-center seed script
└── src/server.ts     # Application entry point and route registration
```

## Requirements

- Node.js 22
- npm
- MongoDB or MongoDB Atlas
- Stripe test-mode account
- Cloudinary account for image uploads
- Google Gemini API key for the assistant

## Environment Variables

Copy the example file:

```bash
cp .env.example .env
```

| Variable | Local value | Purpose |
| --- | --- | --- |
| `PORT` | `5000` | Local server port |
| `MONGODB_URI` | Local or Atlas MongoDB URI | Database connection |
| `FRONTEND_URL` | `http://localhost:3000` | JWT issuer/audience, CORS origin, and redirects |
| `STRIPE_SECRET_KEY` | Stripe test secret key | Create and retrieve Checkout Sessions |
| `STRIPE_WEBHOOK_SECRET` | Stripe CLI or Dashboard signing secret | Verify signed webhooks |
| `GEMINI_API_KEY` | Gemini API key | Generate assistant replies |
| `CLOUDINARY_CLOUD_NAME` | Cloudinary cloud name | Image uploads |
| `CLOUDINARY_API_KEY` | Cloudinary API key | Image uploads |
| `CLOUDINARY_API_SECRET` | Cloudinary API secret | Image uploads |

Never commit `.env` or real credentials.

`FRONTEND_URL` must exactly match the Better Auth frontend URL used to issue JWTs.

## Local Setup

```bash
cd backend
npm install
cp .env.example .env
npm run dev
```

The API runs at `http://localhost:5000`.

Keep the frontend running at `http://localhost:3000` and set its
`NEXT_PUBLIC_API_URL=http://localhost:5000`.

## Seed Recycling Centers

```bash
npm run seed:centers
```

## Available Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the server with file watching |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled server |
| `npm test` | Run backend unit tests |
| `npm run seed:centers` | Seed recycling center records |

## API Overview

| Route group | Responsibility |
| --- | --- |
| `/` | API health response |
| `/api/me` | Authenticated user identity |
| `/api/categories`, `/api/areas` | Public active categories and service areas |
| `/api/requests`, `/api/profile`, `/api/payments`, `/api/notifications`, `/api/ai` | Customer APIs |
| `/api/operator/requests`, `/api/operator/recycling` | Operator APIs |
| `/api/admin/categories`, `/api/admin/areas`, `/api/admin/operators`, `/api/admin/requests` | Admin APIs |
| `/api/uploads` | Authenticated image uploads |
| `/api/payments/webhook` | Raw-body Stripe webhook |

## Request Lifecycle

```text
REQUESTED -> APPROVED -> SCHEDULED -> COLLECTED
          -> AWAITING_PAYMENT -> PAID -> COMPLETED
```

Alternative states are `REJECTED` and `CANCELLED`.

## Security and Authorization

- Protected routes require `Authorization: Bearer <JWT>`.
- JWT issuer, audience, and JWKS are verified against `FRONTEND_URL`.
- Express re-reads the current database user, role, and active status.
- Customer resources require ownership.
- Operator resources require assignment or the Operator role as appropriate.
- Admin resources require the Admin role.
- Client-supplied roles, status, operator, and fee values are ignored or validated.
- Final fees are calculated server-side from verified weight and saved unit prices.
- Stripe payment success is not trusted from browser redirects alone.

## Stripe Testing

Use Stripe test mode for local development.

Start webhook forwarding in a separate terminal:

```bash
stripe listen \
  --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired \
  --forward-to http://localhost:5000/api/payments/webhook
```

Set `STRIPE_WEBHOOK_SECRET` to the signing secret printed by the Stripe CLI.
The webhook route must receive the raw request body before `express.json()`.

## Verification

```bash
npm run build
npm test
```

## Deployment

The live API is deployed on Vercel.

Configure these deployment environment variables:

- `MONGODB_URI`
- `FRONTEND_URL`
- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`
- `GEMINI_API_KEY`
- `CLOUDINARY_CLOUD_NAME`
- `CLOUDINARY_API_KEY`
- `CLOUDINARY_API_SECRET`

Set `FRONTEND_URL` to the deployed frontend origin. MongoDB Atlas network access
must allow the deployment host. Configure the Stripe webhook endpoint to use
the live `/api/payments/webhook` URL and set the matching signing secret.
