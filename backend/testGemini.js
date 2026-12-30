require('dotenv').config();
const { GoogleGenAI } = require('@google/genai');
const genAI = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const models = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-3.8-flash'];
const prompt =
  'Give 3 strengths, 3 weaknesses and 3 suggestions for this resume: ' +
  'Computer science student with projects in React, Node and MongoDB. '.repeat(40);

(async () => {
  for (const model of models) {
    const start = Date.now();
    try {
      const result = await Promise.race([
        genAI.models.generateContent({ model, contents: prompt }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout 60s')), 60000))
      ]);
      console.log(model, 'OK', (Date.now() - start) / 1000 + 's', result.text.length, 'chars');
    } catch (err) {
      console.log(model, 'FAIL', (Date.now() - start) / 1000 + 's', err.status || '', err.message.slice(0, 100));
    }
  }
  process.exit(0);
})();