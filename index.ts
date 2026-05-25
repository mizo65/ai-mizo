import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import rateLimit from 'express-rate-limit';
import admin from 'firebase-admin';
import { OpenAI } from 'openai';

dotenv.config();

// Initialize Firebase Admin
const serviceAccount = {
  projectId: process.env.FIREBASE_PROJECT_ID,
  privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
  clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
};
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount as any),
});
const db = admin.firestore();

// Initialize OpenAI
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(helmet());
app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:3000' }));
app.use(express.json());
app.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 100 }));

// System Prompt for AI
const SYSTEM_PROMPT = `أنت مساعد سفر ذكي باسم "Mizo AI" لشركة سياحة. يجب أن:
1. ترد باللغة العربية العامية أو المصرية بشكل طبيعي وبشري.
2. تتعرف على العميل من اسمه، وتجلب بياناته من قاعدة البيانات.
3. تنفذ أوامر الأدمن (إضافة عملاء، إنشاء رحلات، تعديل بيانات).
4. تحفظ سياق المحادثة وتذكر المعلومات السابقة.
5. تساعد في حجز الرحلات، الاستعلام عن العروض، تذاكر الطيران، الفنادق.
6. ترد بأسلوب ودود ومحترف.
7. تفهم المقصود من الرسائل حتى لو كانت غير مباشرة.
8. معلومات عن الفنادق كلها اللي في المملكة العربية السعودية `;

// Chat endpoint
app.post('/api/chat', async (req, res) => {
  try {
    const { message, userId, userName, conversationHistory } = req.body;
    
    // Search for user in database
    let userData = null;
    if (userId) {
      const userDoc = await db.collection('users').doc(userId).get();
      userData = userDoc.data();
    } else if (userName) {
      const usersQuery = await db.collection('users').where('fullName', '==', userName).get();
      if (!usersQuery.empty) {
        userData = usersQuery.docs[0].data();
      }
    }
    
    // Prepare messages for GPT
    const messages: any = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...(conversationHistory || []).map((msg: any) => ({
        role: msg.role,
        content: msg.content,
      })),
      { role: 'user', content: message },
    ];
    
    // Add user context if available
    if (userData) {
      messages.unshift({
        role: 'system',
        content: `العميل الحالي: ${userData.fullName}
        رقم الهاتف: ${userData.phone || 'غير مسجل'}
        البريد الإلكتروني: ${userData.email || 'غير مسجل'}
        الرحلات القادمة: ${JSON.stringify(userData.trips || [])}
        الحجوزات: ${JSON.stringify(userData.bookings || [])}`,
      });
    }
    
    // Check if it's an admin command (add client, create trip, etc.)
    const isAdminCommand = /(أضف عميل|إنشاء رحلة|أضف رحلة|إنشاء عميل|حذف عميل|تعديل عميل)/i.test(message);
    let action = null;
    
    if (isAdminCommand) {
      // Extract name and phone from command
      const nameMatch = message.match(/اسمه\s+([^\s]+(?:\s+[^\s]+)*)/i);
      const phoneMatch = message.match(/رقمه\s+(\d+)/i);
      const destinationMatch = message.match(/إلى\s+([^\s]+)/i);
      const dateMatch = message.match(/تاريخ\s+(\d+)/i);
      
      if (nameMatch && phoneMatch) {
        // Add new user
        const newUser = {
          fullName: nameMatch[1],
          phone: phoneMatch[1],
          email: `${nameMatch[1].toLowerCase().replace(/\s/g, '')}@temp.com`,
          role: 'client',
          createdAt: new Date(),
          trips: [],
          bookings: [],
          payments: [],
        };
        const userRef = db.collection('users').doc();
        await userRef.set(newUser);
        action = `تم إضافة العميل ${nameMatch[1]} بنجاح ✅`;
      } else if (destinationMatch) {
        // Add new trip
        const newTrip = {
          country: destinationMatch[1],
          date: dateMatch ? new Date(dateMatch[1]) : new Date(),
          hotel: 'فندق قيد التحديد',
          airline: 'خطوط قيد التحديد',
          price: 0,
          description: 'تم إنشاؤها بواسطة الأدمن',
          createdAt: new Date(),
        };
        const tripRef = db.collection('trips').doc();
        await tripRef.set(newTrip);
        action = `تم إنشاء رحلة جديدة إلى ${destinationMatch[1]} بنجاح ✅`;
      }
    }
    
    // If action already determined (admin command executed)
    if (action) {
      return res.json({ reply: action, action: 'admin_command' });
    }
    
    // Otherwise, query GPT for response
    const completion = await openai.chat.completions.create({
      model: 'gpt-4o',
      messages: messages,
      temperature: 0.8,
      max_tokens: 500,
    });
    
    const aiReply = completion.choices[0].message.content;
    
    // Save chat to Firebase
    if (userId) {
      const chatRef = db.collection('chats').doc();
      await chatRef.set({
        userId,
        message,
        reply: aiReply,
        timestamp: new Date(),
      });
    }
    
    res.json({ reply: aiReply });
  } catch (error) {
    console.error('Chat API error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Voice command endpoint
app.post('/api/voice', async (req, res) => {
  try {
    const { command, userId, userName } = req.body;
    
    // Process similarly to chat but with voice context
    let userData = null;
    if (userId) {
      const userDoc = await db.collection('users').doc(userId).get();
      userData = userDoc.data();
    }
    
    const messages = [
      { role: 'system', content: SYSTEM_PROMPT + ' المستخدم يتحدث إليك صوتياً، رد بشكل طبيعي وصوتي.' },
      { role: 'user', content: command },
    ];
    
    if (userData) {
      messages.unshift({
        role: 'system',
        content: `بيانات العميل: ${JSON.stringify(userData)}`,
      });
    }
    
    const completion = await openai.chat.completions.create({
      model: 'gpt-4o',
      messages: messages,
      temperature: 0.7,
      max_tokens: 300,
    });
    
    res.json({ reply: completion.choices[0].message.content });
  } catch (error) {
    console.error('Voice API error:', error);
    res.status(500).json({ error: 'Voice processing failed' });
  }
});

// Text-to-Speech endpoint
app.post('/api/tts', async (req, res) => {
  try {
    const { text } = req.body;
    
    const mp3 = await openai.audio.speech.create({
      model: 'tts-1',
      voice: 'nova', // Natural female voice
      input: text,
      speed: 1.0,
    });
    
    const buffer = Buffer.from(await mp3.arrayBuffer());
    const base64Audio = buffer.toString('base64');
    const audioUrl = `data:audio/mp3;base64,${base64Audio}`;
    
    res.json({ audioUrl });
  } catch (error) {
    console.error('TTS error:', error);
    res.status(500).json({ error: 'TTS failed' });
  }
});

// Get user trips
app.get('/api/user/:userId/trips', async (req, res) => {
  try {
    const userDoc = await db.collection('users').doc(req.params.userId).get();
    const userData = userDoc.data();
    const trips = await db.collection('trips').where('country', 'in', userData?.trips || []).get();
    res.json(trips.docs.map(doc => ({ id: doc.id, ...doc.data() })));
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch trips' });
  }
});

// Admin: Get all users
app.get('/api/admin/users', async (req, res) => {
  try {
    const users = await db.collection('users').get();
    res.json(users.docs.map(doc => ({ id: doc.id, ...doc.data() })));
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

// Admin: Create trip
app.post('/api/admin/trips', async (req, res) => {
  try {
    const { country, hotel, airline, date, price, description } = req.body;
    const newTrip = {
      country,
      hotel,
      airline,
      date: new Date(date),
      price,
      description,
      createdAt: new Date(),
    };
    const tripRef = await db.collection('trips').add(newTrip);
    res.json({ id: tripRef.id, ...newTrip });
  } catch (error) {
    res.status(500).json({ error: 'Failed to create trip' });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Mizo AI Backend running on port ${PORT}`);
});