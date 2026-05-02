const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key';
const DB_PATH = process.env.DB_PATH || '/data/data.json';

app.use(cors());
app.use(express.json());

// Request logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
  next();
});

// Initialize database
let db = {
  users: [],
  habits: [],
  completions: [],
  pushTokens: []
};

// Load data from file
function loadData() {
  try {
    if (fs.existsSync(DB_PATH)) {
      const data = fs.readFileSync(DB_PATH, 'utf8');
      db = JSON.parse(data);
    }
  } catch (error) {
    console.error('Error loading data:', error);
  }
}

// Save data to file
function saveData() {
  try {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
  } catch (error) {
    console.error('Error saving data:', error);
  }
}

// Auth middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'Invalid token' });
    }
    req.user = user;
    next();
  });
};

// Health check
app.get('/', (req, res) => {
  res.json({ status: 'Habit Tracker API is running', timestamp: new Date().toISOString() });
});

// Auth routes
app.post('/api/register', async (req, res) => {
  try {
    const { email, password, name } = req.body;
    
    if (db.users.find(u => u.email === email)) {
      return res.status(400).json({ error: 'User already exists' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = {
      id: Date.now().toString(),
      email,
      password: hashedPassword,
      name,
      createdAt: new Date().toISOString()
    };

    db.users.push(user);
    saveData();

    const token = jwt.sign({ userId: user.id, email }, JWT_SECRET);
    res.json({ token, user: { id: user.id, email: user.email, name: user.name } });
  } catch (error) {
    res.status(500).json({ error: 'Registration failed' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = db.users.find(u => u.email === email);

    if (!user || !await bcrypt.compare(password, user.password)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign({ userId: user.id, email }, JWT_SECRET);
    res.json({ token, user: { id: user.id, email: user.email, name: user.name } });
  } catch (error) {
    res.status(500).json({ error: 'Login failed' });
  }
});

// Habits routes
app.get('/api/habits', authenticateToken, (req, res) => {
  const userHabits = db.habits.filter(h => h.userId === req.user.userId);
  res.json(userHabits);
});

app.post('/api/habits', authenticateToken, (req, res) => {
  const { name, description, reminderTime, color } = req.body;
  const habit = {
    id: Date.now().toString(),
    userId: req.user.userId,
    name,
    description,
    reminderTime,
    color: color || '#0ea5e9',
    createdAt: new Date().toISOString()
  };

  db.habits.push(habit);
  saveData();
  res.json(habit);
});

app.delete('/api/habits/:id', authenticateToken, (req, res) => {
  const habitId = req.params.id;
  db.habits = db.habits.filter(h => h.id !== habitId || h.userId !== req.user.userId);
  db.completions = db.completions.filter(c => c.habitId !== habitId);
  saveData();
  res.json({ success: true });
});

// Completions routes
app.get('/api/completions', authenticateToken, (req, res) => {
  const userHabits = db.habits.filter(h => h.userId === req.user.userId).map(h => h.id);
  const completions = db.completions.filter(c => userHabits.includes(c.habitId));
  res.json(completions);
});

app.post('/api/completions', authenticateToken, (req, res) => {
  const { habitId } = req.body;
  const today = new Date().toISOString().split('T')[0];
  
  const existing = db.completions.find(c => 
    c.habitId === habitId && c.date === today
  );

  if (existing) {
    return res.status(400).json({ error: 'Already completed today' });
  }

  const completion = {
    id: Date.now().toString(),
    habitId,
    date: today,
    completedAt: new Date().toISOString()
  };

  db.completions.push(completion);
  saveData();
  res.json(completion);
});

// Analytics route
app.get('/api/analytics', authenticateToken, (req, res) => {
  const userHabits = db.habits.filter(h => h.userId === req.user.userId);
  const userHabitIds = userHabits.map(h => h.id);
  const completions = db.completions.filter(c => userHabitIds.includes(c.habitId));

  const analytics = {
    totalHabits: userHabits.length,
    totalCompletions: completions.length,
    streaks: {},
    weeklyData: []
  };

  // Calculate streaks
  userHabits.forEach(habit => {
    const habitCompletions = completions.filter(c => c.habitId === habit.id);
    let streak = 0;
    let date = new Date();
    
    while (true) {
      const dateStr = date.toISOString().split('T')[0];
      if (habitCompletions.find(c => c.date === dateStr)) {
        streak++;
        date.setDate(date.getDate() - 1);
      } else {
        break;
      }
    }
    
    analytics.streaks[habit.id] = streak;
  });

  // Weekly completion data
  for (let i = 6; i >= 0; i--) {
    const date = new Date();
    date.setDate(date.getDate() - i);
    const dateStr = date.toISOString().split('T')[0];
    const dayCompletions = completions.filter(c => c.date === dateStr).length;
    
    analytics.weeklyData.push({
      date: dateStr,
      completions: dayCompletions
    });
  }

  res.json(analytics);
});

// Push token management
app.post('/api/push-token', authenticateToken, (req, res) => {
  const { token } = req.body;
  const existing = db.pushTokens.find(t => t.userId === req.user.userId);
  
  if (existing) {
    existing.token = token;
  } else {
    db.pushTokens.push({
      userId: req.user.userId,
      token,
      createdAt: new Date().toISOString()
    });
  }
  
  saveData();
  res.json({ success: true });
});

// Load initial data
loadData();

// Schedule reminder notifications (placeholder)
cron.schedule('0 * * * *', () => {
  console.log('Checking for habit reminders...');
  // In production, this would send push notifications
  // using the stored push tokens and habit reminder times
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});