require('dotenv').config();

const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const pdfParse = require('pdf-parse');
const fs = require('fs');
const { GoogleGenAI } = require('@google/genai');

const User = require('./models/User');
const Resume = require('./models/Resume');
const Interview = require('./models/Interview');
const verifyToken = require('./middleware/authMiddleware');
const rateLimiter = require('./middleware/rateLimiter');
const { addJob, getJobStatus } = require('./jobQueue');

const genAI = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const app = express();

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'uploads/');
    },
    filename: (req, file, cb) => {
        cb(null, Date.now() + '-' + file.originalname);
    }
});
const upload = multer({ storage: storage });

app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 5000;

mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('MongoDB connected!'))
  .catch((err) => console.log('MongoDB connection error:', err));

// ---------- Gemini helper ----------
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Gemini request timed out')), ms)
    )
  ]);
}

async function generateWithRetry(prompt, retries = 3) {
  const models = ["gemini-flash-lite-latest", "gemini-flash-latest"];

  for (let m = 0; m < models.length; m++) {
    const isLastModel = m === models.length - 1;

    for (let i = 0; i < retries; i++) {
      try {
        const result = await withTimeout(
          genAI.models.generateContent({
            model: models[m],
            contents: prompt
          }),
          45000
        );
        return result.text;
      } catch (err) {
        const isBusy = err.status === 503;

        if (!isBusy) {
          if (isLastModel) throw err;
          break;
        }
        if (i === retries - 1) {
          if (isLastModel) throw err;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, Math.pow(2, i) * 1000));
      }
    }
  }
}

// ---------- SIGNUP ----------
app.post('/api/signup', async (req, res) => {
    try {
        const { name, email, password } = req.body;
        const hashedPassword = await bcrypt.hash(password, 10);

        const newUser = new User({ name, email, password: hashedPassword });
        await newUser.save();

        res.status(201).json({
            message: 'signup successful',
            user: { name: newUser.name, email: newUser.email }
        });
    } catch (err) {
        console.log(err);
        res.status(500).json({ message: 'Signup failed', error: err.message });
    }
});

// ---------- LOGIN ----------
app.post('/api/login', async (req, res) => {
    try {
        const { email, password } = req.body;

        const user = await User.findOne({ email });
        if (!user) {
            return res.status(400).json({ message: 'User not found' });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(400).json({ message: 'Invalid credentials' });
        }

        const token = jwt.sign(
            { userId: user._id, email: user.email },
            process.env.JWT_SECRET,
            { expiresIn: '1h' }
        );

        res.status(200).json({
            message: 'Login successful',
            token,
            user: { name: user.name, email: user.email }
        });
    } catch (err) {
        console.log(err);
        res.status(500).json({ message: 'Login failed', error: err.message });
    }
});

// ---------- DASHBOARD (protected) ----------
app.get('/api/dashboard', verifyToken, async (req, res) => {
  try {
    res.json({
      message: `Welcome to your dashboard, ${req.user.email}!`,
      stats: {
        interviewsCompleted: 0,
        resumeScore: 0
      }
    });
  } catch (err) {
    res.status(500).json({ message: 'Error fetching dashboard data' });
  }
});

// ---------- RESUME UPLOAD ----------
app.post('/api/upload-resume', verifyToken, upload.single('resume'), async (req, res) => {
    try {
        const filePath = `uploads/${req.file.filename}`;
        const fileBuffer = fs.readFileSync(filePath);
        const pdfData = await pdfParse(fileBuffer);

        const newResume = new Resume({
            user: req.user.userId,
            filename: req.file.filename,
            extractedText: pdfData.text
        });
        await newResume.save();

        res.json({
            message: 'Resume uploaded successfully!',
            resumeId: newResume._id,
            textPreview: pdfData.text.substring(0, 200)
        });
    } catch (err) {
        console.log(err);
        res.status(500).json({ message: 'Resume upload failed', error: err.message });
    }
});

// ---------- RESUME LIST (sirf logged-in user ke) ----------
app.get('/api/resumes', verifyToken, async (req, res) => {
  try {
    const resumes = await Resume.find({
      user: req.user.userId,
      extractedText: { $exists: true, $ne: '' }
    })
      .select('filename uploadedAt')
      .sort({ uploadedAt: -1 });

    res.json({ resumes });
  } catch (err) {
    console.log(err);
    res.status(500).json({ message: 'Failed to fetch resumes' });
  }
});

// ---------- RESUME ANALYSIS ----------
app.post('/api/analyze-resume/:resumeId', verifyToken, rateLimiter(5, 0.017), async (req, res) => {
  try {
    const resume = await Resume.findById(req.params.resumeId);

    if (!resume || resume.user.toString() !== req.user.userId) {
      return res.status(404).json({ message: 'Resume not found' });
    }

    const prompt = `You are an experienced HR recruiter. Analyze the following resume and provide feedback in this exact format:

Strengths:
- (list 3 strengths)

Weaknesses:
- (list 3 weaknesses)

Suggestions:
- (list 3 suggestions for improvement)

Resume text:
${resume.extractedText}`;

    const analysisText = await generateWithRetry(prompt);

    res.json({
      message: 'Analysis complete',
      analysis: analysisText
    });
  } catch (err) {
    console.log(err);
    res.status(500).json({ message: 'Analysis failed', error: err.message });
  }
});

// ---------- INTERVIEW START ----------
app.post('/api/interview/start/:resumeId', verifyToken, rateLimiter(5, 0.017), async (req, res) => {
  try {
    const resume = await Resume.findById(req.params.resumeId);

    if (!resume || resume.user.toString() !== req.user.userId) {
      return res.status(404).json({ message: 'Resume not found' });
    }

    const prompt = `You are an interviewer conducting a mock interview. Based on the following resume, ask ONE relevant technical or behavioral interview question. Just give the question directly, no extra text.

Resume text:
${resume.extractedText}`;

    const questionText = await generateWithRetry(prompt);

    const newInterview = new Interview({
      user: req.user.userId,
      questions: [
        { question: questionText, answer: '', feedback: '' }
      ]
    });
    await newInterview.save();

    res.json({
      message: 'Interview started',
      interviewId: newInterview._id,
      question: questionText
    });
  } catch (err) {
    console.log(err);
    res.status(500).json({ message: 'Failed to start interview', error: err.message });
  }
});

// ---------- INTERVIEW ANSWER ----------
app.post('/api/interview/answer/:interviewId', verifyToken, rateLimiter(10, 0.05), async (req, res) => {
  try {
    const { answer } = req.body;

    if (!answer || !answer.trim()) {
      return res.status(400).json({ message: 'Answer cannot be empty' });
    }

    const interview = await Interview.findById(req.params.interviewId);

    if (!interview || interview.user.toString() !== req.user.userId) {
      return res.status(404).json({ message: 'Interview not found' });
    }

    const lastQuestionIndex = interview.questions.length - 1;
    const currentQuestion = interview.questions[lastQuestionIndex].question;

    const evaluationPrompt = `You are an interviewer evaluating a candidate's answer.

Question asked: ${currentQuestion}
Candidate's answer: ${answer}

Provide brief, constructive feedback (2-3 sentences) on this answer.`;

    const feedbackText = await generateWithRetry(evaluationPrompt);

    interview.questions[lastQuestionIndex].answer = answer;
    interview.questions[lastQuestionIndex].feedback = feedbackText;
    await interview.save();

    res.json({
      message: 'Answer evaluated',
      feedback: feedbackText
    });
  } catch (err) {
    console.log(err);
    res.status(500).json({ message: 'Failed to evaluate answer', error: err.message });
  }
});

// ---------- INTERVIEW START (job queue version) ----------
app.post('/api/interview/start-queued/:resumeId', verifyToken, rateLimiter(5, 0.017), async (req, res) => {
  try {
    const resume = await Resume.findById(req.params.resumeId);

    if (!resume || resume.user.toString() !== req.user.userId) {
      return res.status(404).json({ message: 'Resume not found' });
    }

    const jobId = `interview-${Date.now()}`;

    const jobFunction = async () => {
      const prompt = `You are an interviewer conducting a mock interview. Based on the following resume, ask ONE relevant technical or behavioral interview question. Just give the question directly, no extra text.

Resume text:
${resume.extractedText}`;

      const questionText = await generateWithRetry(prompt);

      const newInterview = new Interview({
        user: req.user.userId,
        questions: [{ question: questionText, answer: '', feedback: '' }]
      });
      await newInterview.save();

      return { interviewId: newInterview._id, question: questionText };
    };

    addJob(jobId, jobFunction);

    res.json({
      message: 'Interview request queued! Check status using jobId.',
      jobId
    });
  } catch (err) {
    console.log(err);
    res.status(500).json({ message: 'Failed to queue interview', error: err.message });
  }
});

app.get('/api/job-status/:jobId', verifyToken, (req, res) => {
  const status = getJobStatus(req.params.jobId);
  res.json(status);
});

app.listen(PORT, () => {
    console.log(`server is running on http://localhost:${PORT}`);
    console.log('API Key loaded:', process.env.GEMINI_API_KEY ? 'Yes' : 'No');
});