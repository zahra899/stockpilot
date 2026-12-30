# StockPilot
Inventory management with rule-based alerts and a Groq AI assistant.
Stack: Express, Prisma, PostgreSQL, HTML/JavaScript.

## Run
    cd backend
    npm install
    copy .env.example .env   (set DB password and GROQ_API_KEY)
    npm run db:push
    npm run db:seed          (deletes existing data)
    npm run dev
Open http://localhost:5000
