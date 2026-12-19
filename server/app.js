import dotenv from 'dotenv';
import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import cors from 'cors';
import connectDB from './config/db.js';
import connectCloudinry from './config/cloudinary.js';

import helmet from "helmet";
import limiter from './middlewares/rateLimiter.js';
import cookieParser from 'cookie-parser';
import csrfProtection from './middlewares/csrfProtection.js';

import userRouter from './routes/userRoute.js';
import adminRouter from './routes/adminRoute.js';
import cartRouter from './routes/cartRoute.js';
import productRouter from './routes/productRoute.js';
import orderRouter from './routes/orderRoute.js';
import homepageRouter from './routes/homepageRoute.js';
import policyRouter from './routes/policyRoute.js';
import storefrontRouter from './routes/storefrontRoute.js';
import reviewRouter from './routes/reviewRoute.js';

dotenv.config();
const app= express();
const httpServer = createServer(app);
const PORT = process.env.PORT || 4001;
const __dirname = path.dirname(fileURLToPath(import.meta.url));


const getAllowedOrigins = () => {
    const configuredOrigins = [process.env.CORS_ORIGIN, process.env.CORS_ORIGINS]
        .filter(Boolean)
        .flatMap((value) => value.split(','))
        .map((value) => value.trim().replace(/\/+$/, ''))
        .filter(Boolean);
    if (process.env.NODE_ENV !== 'production') {
        configuredOrigins.push(
            'http://localhost:5173',
            'https://israrelixir.official-suleman01.workers.dev',
            'https://israr-elixir.pages.dev',
            'https://israr-elixir-frontend.vercel.app',
        );
    }
    return [...new Set(configuredOrigins)];
};

const allowedOrigins = getAllowedOrigins();
connectCloudinry();

app.use(express.json({
    verify: (req, _res, buffer) => {
        req.rawBody = Buffer.from(buffer);
    },
}));

app.locals.allowedOrigins = allowedOrigins;
app.use(
  cors({
    origin: getAllowedOrigins(),
    credentials: true,
    methods: [
      "GET",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "OPTIONS",
    ],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
    ],
  })
);

app.use(limiter);
app.use(helmet());
app.use(cookieParser());
app.use(csrfProtection);

app.get('/', (req, res) => {
    res.send('Server is running successfully');
});

app.get("/api/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Backend is running",
  });
});

app.use('/api/user',userRouter);
app.use('/api/admin',adminRouter);
app.use('/api/cart',cartRouter);
app.use('/api/product',productRouter);
app.use('/api/order',orderRouter);
app.use('/api/homepage', homepageRouter);
app.use('/api/policies', policyRouter);
app.use('/api/storefront', storefrontRouter);
app.use('/api/reviews', reviewRouter);

app.get(/^(?!\/api\/).*/, (req, res) => {
    res.sendFile(path.join(__dirname, '../client/dist/index.html'), (error) => {
        if (error && !res.headersSent) {
            res.status(404).json({ success: false, message: 'Page not found' });
        }
    });
});

const startServer = async () => {
    try {
        await connectDB();
        httpServer.listen(PORT, () => {
            console.log(`Server is running on http://localhost:${PORT}`);
        });
    } catch (error) {
        console.error(`Startup failed: ${error.message}`);
        process.exit(1);
    }
};

startServer();
