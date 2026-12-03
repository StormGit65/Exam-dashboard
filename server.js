require('dotenv').config();

const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const { webcrypto } = require('crypto');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const sync = require('./sync');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_NAME = process.env.DB_NAME || 'ExamPrep';

// Database references
let db;              // Primary working database (local or atlas)
let localDb = null;   // Local MongoDB connection
let atlasDb = null;   // Atlas MongoDB connection
let localClient = null;
let atlasClient = null;

// Ensure uploads and study-workspaces directories exist
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const studyWorkspacesDir = path.join(__dirname, 'study-workspaces');
if (!fs.existsSync(studyWorkspacesDir)) fs.mkdirSync(studyWorkspacesDir, { recursive: true });

// Multer config for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const base = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '_');
    cb(null, `${base}-${Date.now()}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } });

// Middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(uploadsDir));

// Study App music directories (serves prebuilt STUDY-APP/music and optional public/study/music)
const studyMusicDirs = [
  path.join(__dirname, 'STUDY-APP', 'music'),
  path.join(__dirname, 'public', 'study', 'music')
];
for (const dir of studyMusicDirs) {
  if (fs.existsSync(dir)) {
    app.use('/study/music', express.static(dir));
  }
}

// ─── Write-tracking middleware ──────────────────────────────
// Updates _syncMeta.lastUpdated on every successful write operation
app.use(async (req, res, next) => {
  // Only track write methods on API routes (not sync routes or Atlas-synced study default routes)
  if (['POST', 'PUT', 'DELETE'].includes(req.method) && 
      req.path.startsWith('/api/') && 
      !req.path.startsWith('/api/sync/') &&
      req.path !== '/api/study/sync' &&
      !req.path.startsWith('/api/study/default-files')) {
    const originalJson = res.json.bind(res);
    res.json = function (data) {
      // After successful response, update sync timestamp
      if (res.statusCode < 400 && db) {
        sync.setLastUpdated(db).catch(() => {});
      }
      return originalJson(data);
    };
  }
  next();
});

// ─── Database connection guard ──────────────────────────────
// If no database is connected, serve error page instead of crashing
app.use((req, res, next) => {
  if (
    !db &&
    req.path.startsWith('/api/') &&
    !req.path.startsWith('/api/sync/') &&
    req.path !== '/api/study/music' &&
    !req.path.startsWith('/api/study/default-files')
  ) {
    return res.status(503).json({ 
      error: 'Database not connected', 
      mode: sync.syncState.mode,
      message: 'No database is available. Please check your .env configuration.'
    });
  }
  next();
});

// ─── Connect to databases and sync ──────────────────────────
async function connectDB() {
  console.log('\n┌─── Kaizen — Database Connection ───┐');
  
  const localUri = process.env.MONGO_LOCAL_URI;
  const atlasUri = process.env.MONGO_ATLAS_URI;
  
  // Try connecting to both databases
  const localResult = await sync.tryConnect(localUri, DB_NAME, 'Local MongoDB');
  const atlasResult = await sync.tryConnect(atlasUri, DB_NAME, 'MongoDB Atlas');
  
  if (localResult) {
    localClient = localResult.client;
    localDb = localResult.db;
    sync.syncState.localConnected = true;
  }
  if (atlasResult) {
    atlasClient = atlasResult.client;
    atlasDb = atlasResult.db;
    sync.syncState.atlasConnected = true;
  }
  
  // Determine mode
  const mode = sync.determineMode(localResult, atlasResult);
  sync.syncState.mode = mode;
  
  if (mode === 'NONE') {
    console.log('\n  ⚠ NO DATABASE AVAILABLE — Server will start but data features are disabled');
    console.log('    Configure MONGO_LOCAL_URI or MONGO_ATLAS_URI in .env file');
    console.log('└────────────────────────────────────┘\n');
    // Don't exit — serve error page instead
    return;
  }
  
  // Set primary database
  if (mode === 'DUAL' || mode === 'LOCAL_ONLY') {
    db = localDb;
  } else {
    db = atlasDb;
  }
  
  // Run startup sync
  await sync.syncOnStartup(localDb, atlasDb, mode, localClient, atlasClient, DB_NAME);
  
  // Sync local study-workspaces/*.json files with primary DB
  await syncStudyFilesWithDb(db);
  
  // Create a local JSON backup after sync is complete
  await createStartupBackup(db);
  
  console.log(`\n  ◉ Primary database: ${mode === 'ATLAS_ONLY' ? 'Atlas' : 'Local'}`);
  console.log('└────────────────────────────────────┘\n');
}

// ─── Startup JSON Backup ────────────────────────────────────
// Creates a JSON backup of all collections to the backup/ folder
// on every server start. Keeps the 10 most recent backups.
const BACKUP_DIR = path.join(__dirname, 'backup');
const MAX_BACKUPS = 10;

async function createStartupBackup(sourceDb) {
  try {
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
    const backupFile = path.join(BACKUP_DIR, `${DB_NAME}_${timestamp}.json`);

    const backup = { 
      dbName: DB_NAME,
      createdAt: new Date().toISOString(),
      collections: {}
    };

    let totalDocs = 0;
    for (const col of sync.COLLECTIONS) {
      const docs = await sourceDb.collection(col).find({}).toArray();
      backup.collections[col] = docs;
      totalDocs += docs.length;
    }

    // Also backup sync meta
    const meta = await sourceDb.collection('_syncMeta').findOne({ _id: 'sync' });
    if (meta) backup.syncMeta = meta;

    fs.writeFileSync(backupFile, JSON.stringify(backup, null, 2));
    const sizeKB = (fs.statSync(backupFile).size / 1024).toFixed(0);
    console.log(`\n  💾 Startup backup: ${path.basename(backupFile)} (${totalDocs} docs, ${sizeKB} KB)`);

    // Prune old JSON backups (keep only MAX_BACKUPS most recent)
    const backupFiles = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.startsWith(DB_NAME + '_') && f.endsWith('.json'))
      .sort()
      .reverse(); // newest first

    if (backupFiles.length > MAX_BACKUPS) {
      const toDelete = backupFiles.slice(MAX_BACKUPS);
      for (const file of toDelete) {
        fs.unlinkSync(path.join(BACKUP_DIR, file));
        console.log(`  🗑️  Pruned old backup: ${file}`);
      }
    }
  } catch (err) {
    // Backup failure should never prevent the server from starting
    console.error(`  ⚠ Startup backup failed: ${err.message}`);
  }
}

// ─── EXAM ROUTES ────────────────────────────────────────────

// Get all exams
app.get('/api/exams', async (req, res) => {
  try {
    // Auto-archive exams whose examDate+time has passed
    const now = new Date();
    const todayMidnight = new Date();
    todayMidnight.setHours(0, 0, 0, 0);

    const pastExams = await db.collection('exams').find({ deleted: { $ne: true }, isArchived: { $ne: true },
      manuallyUnarchived: { $ne: true },
      examDate: { $ne: null }
    }).toArray();

    for (const exam of pastExams) {
      const examDate = new Date(exam.examDate);
      examDate.setHours(0, 0, 0, 0);
      let shouldArchive = false;

      if (examDate < todayMidnight) {
        // Exam date is strictly in the past
        shouldArchive = true;
      } else if (examDate.getTime() === todayMidnight.getTime() && exam.examTimeRange) {
        // Exam is today — check if end time has passed
        const endMatch = exam.examTimeRange.match(/-\s*(\d{1,2}):(\d{2})\s*(AM|PM)/i);
        if (endMatch) {
          let endH = parseInt(endMatch[1]);
          const endM = parseInt(endMatch[2]);
          const endP = endMatch[3].toUpperCase();
          if (endP === 'PM' && endH !== 12) endH += 12;
          if (endP === 'AM' && endH === 12) endH = 0;
          const endMinutes = endH * 60 + endM;
          const nowMinutes = now.getHours() * 60 + now.getMinutes();
          if (nowMinutes > endMinutes) shouldArchive = true;
        }
      }

      if (shouldArchive) {
        const baseName = exam.baseName || exam.name.replace(/\s*\(Session\s*\d+\)$/i, '');
        const year = exam.examYear || (exam.examDate ? new Date(exam.examDate).getFullYear().toString() : new Date().getFullYear().toString());
        const existing = await db.collection('exams').countDocuments({ isArchived: true, baseName, examYear: year });
        const batchNum = existing + 1;
        await db.collection('exams').updateOne(
          { _id: exam._id },
          { $set: { updatedAt: new Date(),  isArchived: true, baseName, examYear: year, batchLabel: `Session ${batchNum}` } }
        );
      }
    }

    const exams = await db.collection('exams').find({ deleted: { $ne: true } }).sort({ createdAt: -1 }).toArray();
    res.json(exams);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get single exam
app.get('/api/exams/:id', async (req, res) => {
  try {
    const exam = await db.collection('exams').findOne({ deleted: { $ne: true }, _id: new ObjectId(req.params.id) });
    if (!exam) return res.status(404).json({ error: 'Exam not found' });
    res.json(exam);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create exam
app.post('/api/exams', async (req, res) => {
  try {
    const { name, examDate, examYear, color, sections, baseName, examTimeRange } = req.body;
    if (!name) return res.status(400).json({ error: 'Exam name is required' });

    // Prevent past-date exam creation
    if (examDate) {
      const selected = new Date(examDate);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      selected.setHours(0, 0, 0, 0);
      if (selected < today) {
        return res.status(400).json({ error: 'Exam date cannot be in the past' });
      }
    }

    const upperName = name.toUpperCase();
    const exam = {
      name: upperName,
      baseName: (baseName || name).toUpperCase(),
      examDate: examDate ? new Date(examDate) : null,
      examYear: examYear || new Date().getFullYear().toString(),
      color: color || '#f5c518',
      examTimeRange: examTimeRange || '',
      isArchived: false,
      sections: sections || [],
      order: Date.now(),
      createdAt: new Date()
    };

    const result = await db.collection('exams').insertOne({ ...exam, updatedAt: new Date() });
    exam._id = result.insertedId;
    res.status(201).json(exam);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update exam
app.put('/api/exams/:id', async (req, res) => {
  try {
    const updates = {};
    if (req.body.name) updates.name = req.body.name.toUpperCase();
    if (req.body.examDate !== undefined) updates.examDate = req.body.examDate ? new Date(req.body.examDate) : null;
    if (req.body.examYear) updates.examYear = req.body.examYear;
    if (req.body.color) updates.color = req.body.color;
    if (req.body.baseName) updates.baseName = req.body.baseName.toUpperCase();
    if (req.body.sections !== undefined) {
      updates.sections = req.body.sections;
      const oldExam = await db.collection('exams').findOne({ deleted: { $ne: true }, _id: new ObjectId(req.params.id) });
      const oldSections = oldExam.sections || [];
      const newSections = req.body.sections;

      // Build old-index → new-index map using sectionId (stable), falling back to name for legacy sections
      const oldToNew = {};
      oldSections.forEach((os, oldIdx) => {
        let newIdx = -1;
        if (os.sectionId) {
          // Prefer matching by stable ID
          newIdx = newSections.findIndex(ns => ns.sectionId && ns.sectionId === os.sectionId);
        }
        if (newIdx === -1) {
          // Fallback: match by name (legacy sections without sectionId)
          newIdx = newSections.findIndex(ns => ns.name === os.name);
        }
        if (newIdx !== -1) oldToNew[oldIdx] = newIdx;
      });

      const mocks = await db.collection('mocks').find({ deleted: { $ne: true }, examId: new ObjectId(req.params.id) }).toArray();
      for (const mock of mocks) {
        if (mock.sectionScores && mock.sectionScores.length > 0) {
          const newSectionScores = [];
          let newTotalScore = 0;
          let newMaxScore = 0;

          for (let newIdx = 0; newIdx < newSections.length; newIdx++) {
            const sec = newSections[newIdx];
            const oldIdxStr = Object.keys(oldToNew).find(key => oldToNew[key] === newIdx);

            if (oldIdxStr !== undefined && mock.sectionScores[oldIdxStr]) {
              const oldScore = mock.sectionScores[oldIdxStr];
              const perC = sec.perCorrect !== undefined ? sec.perCorrect : 1;
              const perW = sec.perWrong !== undefined ? sec.perWrong : 0;
              const maxMarks = sec.maxMarks || 0;

              const newScoreObj = {
                ...oldScore,
                section: sec.name,
                sectionId: sec.sectionId || null,
                perCorrect: perC,
                perWrong: perW,
                maxMarks: maxMarks
              };
              newSectionScores[newIdx] = newScoreObj;

              if (!newScoreObj._skipped) {
                newTotalScore += (newScoreObj.correct * perC) + (newScoreObj.wrong * perW);
                newMaxScore += maxMarks;
              }
            } else {
              newSectionScores[newIdx] = {
                section: sec.name,
                sectionId: sec.sectionId || null,
                correct: 0,
                wrong: 0,
                perCorrect: sec.perCorrect !== undefined ? sec.perCorrect : 1,
                perWrong: sec.perWrong !== undefined ? sec.perWrong : 0,
                maxMarks: sec.maxMarks || 0,
                _skipped: true
              };
            }
          }

          let newSectionsAttempted = null;
          if (mock.sectionsAttempted) {
             newSectionsAttempted = [];
             for (let i = 0; i < newSections.length; i++) {
                if (!newSectionScores[i]._skipped) {
                   newSectionsAttempted.push(i);
                }
             }
          }

          await db.collection('mocks').updateOne(
            { _id: mock._id },
            { $set: { updatedAt: new Date(),  sectionScores: newSectionScores, totalScore: newTotalScore, maxScore: newMaxScore, sectionsAttempted: newSectionsAttempted } }
          );
        }
      }
    }
    if (req.body.examTimeRange !== undefined) updates.examTimeRange = req.body.examTimeRange;

    // If exam date/time updated to future, clear manuallyUnarchived flag
    if (updates.examDate || updates.examTimeRange !== undefined) {
      const futureDate = updates.examDate || (await db.collection('exams').findOne({ deleted: { $ne: true }, _id: new ObjectId(req.params.id) }))?.examDate;
      if (futureDate) {
        const fd = new Date(futureDate);
        fd.setHours(0,0,0,0);
        const td = new Date();
        td.setHours(0,0,0,0);
        if (fd >= td) {
          updates.manuallyUnarchived = false;
        }
      }
    }

    await db.collection('exams').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { ...updates, updatedAt: new Date() } }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Archive exam
app.put('/api/exams/:id/archive', async (req, res) => {
  try {
    const examId = new ObjectId(req.params.id);
    const exam = await db.collection('exams').findOne({ deleted: { $ne: true }, _id: examId });
    if (!exam) return res.status(404).json({ error: 'Exam not found' });

    const baseName = exam.baseName || exam.name.replace(/\s*\(Session\s*\d+\)$/i, '');
    const year = exam.examYear || new Date().getFullYear().toString();

    // Count existing archives with same baseName AND year
    const existing = await db.collection('exams').countDocuments({ isArchived: true, baseName, examYear: year });
    const batchNum = existing + 1;

    await db.collection('exams').updateOne(
      { _id: examId },
      { $set: { updatedAt: new Date(),  isArchived: true, baseName, examYear: year, batchLabel: `Session ${batchNum}` } }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Unarchive exam — move back to active
app.put('/api/exams/:id/unarchive', async (req, res) => {
  try {
    const examId = new ObjectId(req.params.id);
    const exam = await db.collection('exams').findOne({ deleted: { $ne: true }, _id: examId });
    if (!exam) return res.status(404).json({ error: 'Exam not found' });

    await db.collection('exams').updateOne(
      { _id: examId },
      { $set: { updatedAt: new Date(),  isArchived: false, manuallyUnarchived: true }, $unset: { batchLabel: '' } }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update archived exam batch label
app.put('/api/exams/:id/batch-name', async (req, res) => {
  try {
    const { batchLabel } = req.body;
    if (!batchLabel) return res.status(400).json({ error: 'Batch label is required' });
    await db.collection('exams').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { updatedAt: new Date(),  batchLabel } }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get distinct archived exam info for suggestions
app.get('/api/archived-exam-names', async (req, res) => {
  try {
    const archived = await db.collection('exams').find({ deleted: { $ne: true }, isArchived: true }).toArray();
    // Group by baseName, return one representative per baseName
    const nameMap = {};
    archived.forEach(ex => {
      const bn = ex.baseName || ex.name;
      if (!nameMap[bn]) {
        nameMap[bn] = { baseName: bn, color: ex.color, sections: ex.sections || [] };
      }
    });
    res.json(Object.values(nameMap));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// Reorder exams
app.put('/api/exams/reorder', async (req, res) => {
  try {
    const { updates } = req.body;
    if (!updates || !Array.isArray(updates)) return res.status(400).json({ error: 'Updates array is required' });

    await Promise.all(updates.map(u => 
      db.collection('exams').updateOne(
        { _id: new ObjectId(u.id) },
        { $set: { updatedAt: new Date(),  order: u.order } }
      )
    ));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete exam (cascade)
app.delete('/api/exams/:id', async (req, res) => {
  try {
    const examId = new ObjectId(req.params.id);
    await db.collection('mocks').updateMany({ examId }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    await db.collection('goals').updateMany({ examId }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    await db.collection('exams').updateOne({ _id: examId }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── MOCK ROUTES ────────────────────────────────────────────

// Get mocks for exam
app.get('/api/exams/:id/mocks', async (req, res) => {
  try {
    const mocks = await db.collection('mocks')
      .find({ deleted: { $ne: true }, examId: new ObjectId(req.params.id) })
      .sort({ mockNumber: 1 })
      .toArray();
    res.json(mocks);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create mock
app.post('/api/exams/:id/mocks', async (req, res) => {
  try {
    const examId = new ObjectId(req.params.id);
    const lastMock = await db.collection('mocks')
      .find({ deleted: { $ne: true }, examId })
      .sort({ mockNumber: -1 })
      .limit(1)
      .toArray();

    const nextNumber = lastMock.length > 0 ? lastMock[0].mockNumber + 1 : 1;

    const mock = {
      examId,
      mockNumber: nextNumber,
      mockName: req.body.mockName || `Mock ${nextNumber}`,
      platform: req.body.platform || '',
      sectionsAttempted: req.body.sectionsAttempted || null, // null = all sections
      attempted: false,
      analyzeDone: false,
      reattemptDone: false,
      sectionScores: [],
      totalScore: null,
      maxScore: null,
      scheduledDate: req.body.scheduledDate || null,
      scheduledTime: req.body.scheduledTime || '',
      createdAt: new Date()
    };

    const result = await db.collection('mocks').insertOne({ ...mock, updatedAt: new Date() });
    mock._id = result.insertedId;
    res.status(201).json(mock);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update mock
app.put('/api/mocks/:id', async (req, res) => {
  try {
    const updates = {};
    if (req.body.mockName !== undefined) updates.mockName = req.body.mockName;
    if (req.body.platform !== undefined) updates.platform = req.body.platform;
    if (req.body.sectionsAttempted !== undefined) updates.sectionsAttempted = req.body.sectionsAttempted;
    if (typeof req.body.attempted === 'boolean') updates.attempted = req.body.attempted;
    if (typeof req.body.analyzeDone === 'boolean') updates.analyzeDone = req.body.analyzeDone;
    if (typeof req.body.reattemptDone === 'boolean') updates.reattemptDone = req.body.reattemptDone;
    if (req.body.scheduledDate !== undefined) updates.scheduledDate = req.body.scheduledDate;
    if (req.body.scheduledTime !== undefined) updates.scheduledTime = req.body.scheduledTime;

    // Section-based scores
    if (req.body.sectionScores !== undefined) {
      updates.sectionScores = req.body.sectionScores;
      // Calculate total from section scores — only include actually attempted sections
      let totalScore = 0;
      let maxScore = 0;
      for (const ss of req.body.sectionScores) {
        if (ss._skipped) continue; // skip non-attempted sections
        const perC = ss.perCorrect || 1;
        const perW = ss.perWrong || 0;
        totalScore += (ss.correct * perC) + (ss.wrong * perW);
        maxScore += ss.maxMarks || 0;
      }
      updates.totalScore = totalScore;
      updates.maxScore = maxScore;
    }

    // Legacy simple correct/wrong (fallback for exams without sections)
    if (req.body.correct !== undefined && req.body.sectionScores === undefined) {
      updates.correct = req.body.correct;
      updates.wrong = req.body.wrong || 0;
      const perC = req.body.perCorrect || 1;
      const perW = req.body.perWrong || 0;
      updates.totalScore = (req.body.correct * perC) + ((req.body.wrong || 0) * perW);
      updates.maxScore = req.body.maxScore || null;
    }

    await db.collection('mocks').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { ...updates, updatedAt: new Date() } }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get distinct platforms used for this exam's mocks
app.get('/api/exams/:id/mock-platforms', async (req, res) => {
  try {
    const platforms = await db.collection('mocks').distinct('platform', {
      examId: new ObjectId(req.params.id),
      platform: { $ne: '' }
    });
    res.json(platforms.filter(Boolean));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Clear all mocks for exam
app.delete('/api/exams/:id/mocks/all', async (req, res) => {
  try {
    await db.collection('mocks').updateMany({ examId: new ObjectId(req.params.id) }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete mock
app.delete('/api/mocks/:id', async (req, res) => {
  try {
    await db.collection('mocks').updateOne({ _id: new ObjectId(req.params.id) }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GOAL ROUTES ────────────────────────────────────────────

// Get goals for exam (today by default)
app.get('/api/exams/:id/goals', async (req, res) => {
  try {
    const date = req.query.date || new Date().toISOString().split('T')[0];
    const goals = await db.collection('goals')
      .find({ deleted: { $ne: true }, examId: new ObjectId(req.params.id), date })
      .sort({ order: 1, createdAt: 1 })
      .toArray();
    res.json(goals);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create goal
app.post('/api/exams/:id/goals', async (req, res) => {
  try {
    const { text } = req.body;
    if (!text) return res.status(400).json({ error: 'Goal text is required' });

    const goal = {
      examId: new ObjectId(req.params.id),
      text,
      completed: false,
      date: new Date().toISOString().split('T')[0],
      order: Date.now(), // default order
      createdAt: new Date()
    };

    const result = await db.collection('goals').insertOne({ ...goal, updatedAt: new Date() });
    goal._id = result.insertedId;
    res.status(201).json(goal);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Toggle goal
app.put('/api/goals/:id', async (req, res) => {
  try {
    const goal = await db.collection('goals').findOne({ deleted: { $ne: true }, _id: new ObjectId(req.params.id) });
    if (!goal) return res.status(404).json({ error: 'Goal not found' });

    await db.collection('goals').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { updatedAt: new Date(),  completed: !goal.completed } }
    );
    res.json({ success: true, completed: !goal.completed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete goal
app.delete('/api/goals/:id', async (req, res) => {
  try {
    await db.collection('goals').updateOne({ _id: new ObjectId(req.params.id) }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GOALS — RANGE QUERY ────────────────────────────────────

// Get goals for a date range
app.get('/api/exams/:id/goals/range', async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) return res.status(400).json({ error: 'start and end dates required' });
    const goals = await db.collection('goals')
      .find({ deleted: { $ne: true }, examId: new ObjectId(req.params.id), date: { $gte: start, $lte: end } })
      .sort({ order: 1, createdAt: 1 })
      .toArray();
    res.json(goals);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update goal text or date
app.put('/api/goals/:id/update', async (req, res) => {
  try {
    const { text, date, time, endTime } = req.body;
    const updates = {};
    if (text) updates.text = text;
    if (date) updates.date = date;
    if (time !== undefined) updates.time = time;
    if (endTime !== undefined) updates.endTime = endTime;

    if (Object.keys(updates).length === 0) return res.status(400).json({ error: 'No updates provided' });
    
    await db.collection('goals').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { ...updates, updatedAt: new Date() } }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Reorder goals
app.put('/api/exams/:id/goals/reorder', async (req, res) => {
  try {
    const { updates } = req.body; // [{ id: '...', order: 0 }, ...]
    if (!updates || !Array.isArray(updates)) return res.status(400).json({ error: 'Updates array is required' });

    await Promise.all(updates.map(u => 
      db.collection('goals').updateOne(
        { _id: new ObjectId(u.id) },
        { $set: { updatedAt: new Date(),  order: u.order } }
      )
    ));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create goal for specific date
app.post('/api/exams/:id/goals/date', async (req, res) => {
  try {
    const { text, date, time, endTime } = req.body;
    if (!text) return res.status(400).json({ error: 'Goal text is required' });
    const goal = {
      examId: new ObjectId(req.params.id),
      text,
      completed: false,
      date: date || new Date().toISOString().split('T')[0],
      time: time || null,
      endTime: endTime || null,
      order: Date.now(),
      createdAt: new Date()
    };
    const result = await db.collection('goals').insertOne({ ...goal, updatedAt: new Date() });
    goal._id = result.insertedId;
    res.status(201).json(goal);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── COMPLETED ENTRIES ──────────────────────────────────────

// Get first activity date for an exam (from entries or goals)
app.get('/api/exams/:id/entries/first', async (req, res) => {
  try {
    const examId = new ObjectId(req.params.id);
    const entry = await db.collection('completedEntries')
      .findOne({ deleted: { $ne: true }, examId }, { sort: { date: 1 } });
    const goal = await db.collection('goals')
      .findOne({ deleted: { $ne: true }, examId }, { sort: { date: 1 } });

    let firstDate = null;
    if (entry && goal) {
      firstDate = entry.date < goal.date ? entry.date : goal.date;
    } else if (entry) {
      firstDate = entry.date;
    } else if (goal) {
      firstDate = goal.date;
    }

    res.json({ firstDate });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get entries for a date
app.get('/api/exams/:id/entries', async (req, res) => {
  try {
    const date = req.query.date || new Date().toISOString().split('T')[0];
    const entries = await db.collection('completedEntries')
      .find({ deleted: { $ne: true }, examId: new ObjectId(req.params.id), date })
      .sort({ order: 1, createdAt: -1 })
      .toArray();
    res.json(entries);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get entries for date range
app.get('/api/exams/:id/entries/range', async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) return res.status(400).json({ error: 'start and end required' });
    const entries = await db.collection('completedEntries')
      .find({ deleted: { $ne: true }, examId: new ObjectId(req.params.id), date: { $gte: start, $lte: end } })
      .sort({ createdAt: -1 })
      .toArray();
    res.json(entries);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get all attachments for docs panel
app.get('/api/exams/:id/entries/attachments', async (req, res) => {
  try {
    const entries = await db.collection('completedEntries')
      .find({ deleted: { $ne: true }, examId: new ObjectId(req.params.id), 'attachments.0': { $exists: true } })
      .project({ _id: 1, date: 1, title: 1, attachments: 1 })
      .sort({ date: -1 })
      .toArray();
    // Flatten attachments with entry context
    const result = [];
    entries.forEach(entry => {
      (entry.attachments || []).forEach(att => {
        result.push({ ...att, entryId: entry._id, entryDate: entry.date, entryTitle: entry.title });
      });
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create entry
app.post('/api/exams/:id/entries', async (req, res) => {
  try {
    const { title, content, date, attachments, pageColor } = req.body;
    const entry = {
      examId: new ObjectId(req.params.id),
      date: date || new Date().toISOString().split('T')[0],
      title: title || 'Today I completed...',
      content: content || '',
      attachments: attachments || [],
      pageColor: pageColor || '',
      createdAt: new Date()
    };
    const result = await db.collection('completedEntries').insertOne({ ...entry, updatedAt: new Date() });
    entry._id = result.insertedId;
    res.status(201).json(entry);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update entry
app.put('/api/entries/:id', async (req, res) => {
  try {
    const updates = {};
    if (req.body.title !== undefined) updates.title = req.body.title;
    if (req.body.content !== undefined) updates.content = req.body.content;
    if (req.body.attachments !== undefined) updates.attachments = req.body.attachments;
    if (req.body.date !== undefined) updates.date = req.body.date;
    if (req.body.pageColor !== undefined) updates.pageColor = req.body.pageColor;
    await db.collection('completedEntries').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { ...updates, updatedAt: new Date() } }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete entry
app.delete('/api/entries/:id', async (req, res) => {
  try {
    await db.collection('completedEntries').updateOne({ _id: new ObjectId(req.params.id) }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Reorder entries for exam
app.put('/api/exams/:id/entries/reorder', async (req, res) => {
  try {
    const { updates } = req.body;
    if (!updates || !Array.isArray(updates)) return res.status(400).json({ error: 'Updates array is required' });

    await Promise.all(updates.map(u => 
      db.collection('completedEntries').updateOne(
        { _id: new ObjectId(u.id) },
        { $set: { updatedAt: new Date(),  order: u.order } }
      )
    ));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── FILE UPLOAD ────────────────────────────────────────────

app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const url = `/uploads/${req.file.filename}`;
  res.json({ url, name: req.file.originalname, size: req.file.size });
});

// ─── MY DESK — PROFILES ─────────────────────────────────────

app.get('/api/desk/profiles', async (req, res) => {
  try {
    const showArchived = req.query.archived === 'true';
    const filter = showArchived ? { deleted: { $ne: true }, archived: true } : { deleted: { $ne: true }, archived: { $ne: true } };
    const profiles = await db.collection('deskProfiles').find(filter).sort({ order: 1, createdAt: 1 }).toArray();
    for (const p of profiles) {
      const pId = p._id.toString();
      const goalCount = await db.collection('goals').countDocuments({ deleted: { $ne: true }, examId: 'desk', profileId: pId });
      if (goalCount > 0) {
        p.hasData = true;
        continue;
      }
      const entryCount = await db.collection('completedEntries').countDocuments({ deleted: { $ne: true }, examId: 'desk', profileId: pId });
      if (entryCount > 0) {
        p.hasData = true;
      } else {
        p.hasData = false;
      }
    }
    res.json(profiles);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/desk/profiles', async (req, res) => {
  try {
    const { name, color } = req.body;
    const profile = { name, color: color || '#a78bfa', order: Date.now(), createdAt: new Date() };
    const result = await db.collection('deskProfiles').insertOne({ ...profile, updatedAt: new Date() });
    profile._id = result.insertedId;
    res.status(201).json(profile);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/desk/profiles/:id', async (req, res) => {
  try {
    const updates = {};
    if (req.body.name) updates.name = req.body.name;
    if (req.body.color) updates.color = req.body.color;
    if (typeof req.body.showInSidebar === 'boolean') updates.showInSidebar = req.body.showInSidebar;
    await db.collection('deskProfiles').updateOne({ _id: new ObjectId(req.params.id) }, { $set: { ...updates, updatedAt: new Date() } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/desk/profiles/action/reorder', async (req, res) => {
  try {
    const { updates } = req.body; // [{ id: '...', order: 0 }, ...]
    if (!updates || !Array.isArray(updates)) return res.status(400).json({ error: 'Updates array is required' });

    await Promise.all(updates.map(u => 
      db.collection('deskProfiles').updateOne(
        { _id: new ObjectId(u.id) },
        { $set: { updatedAt: new Date(),  order: u.order } }
      )
    ));
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/desk/profiles/:id', async (req, res) => {
  try {
    const profileId = req.params.id;
    await db.collection('deskProfiles').updateOne({ _id: new ObjectId(profileId) }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    // Cascade delete tasks and entries for this profile
    await db.collection('goals').updateMany({ examId: 'desk', profileId }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    await db.collection('completedEntries').updateMany({ examId: 'desk', profileId }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Archive a desk profile
app.put('/api/desk/profiles/:id/archive', async (req, res) => {
  try {
    await db.collection('deskProfiles').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { updatedAt: new Date(),  archived: true } }
    );
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Unarchive a desk profile
app.put('/api/desk/profiles/:id/unarchive', async (req, res) => {
  try {
    await db.collection('deskProfiles').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { updatedAt: new Date(),  archived: false } }
    );
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── MY DESK — GOALS (TASKS) ────────────────────────────────

app.get('/api/desk/goals', async (req, res) => {
  try {
    const query = { deleted: { $ne: true }, examId: 'desk' };
    if (req.query.date) query.date = req.query.date;
    if (req.query.profileId) query.profileId = req.query.profileId;

    // Exclude goals from archived desk profiles when requested
    if (req.query.excludeArchived === 'true') {
      const archivedProfiles = await db.collection('deskProfiles').find({ deleted: { $ne: true }, archived: true }).project({ _id: 1 }).toArray();
      const hiddenSidebarProfiles = await db.collection('deskProfiles').find({ deleted: { $ne: true }, showInSidebar: false }).project({ _id: 1 }).toArray();
      const excludeIds = [
        ...archivedProfiles.map(p => p._id.toString()),
        ...hiddenSidebarProfiles.map(p => p._id.toString())
      ];
      const uniqueExcludeIds = [...new Set(excludeIds)];
      if (uniqueExcludeIds.length > 0) {
        query.profileId = { $nin: uniqueExcludeIds };
      }
    }

    const goals = await db.collection('goals').find(query).sort({ order: 1, createdAt: 1 }).toArray();
    res.json(goals);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/desk/goals/range', async (req, res) => {
  try {
    const { start, end, profileId } = req.query;
    const query = { deleted: { $ne: true }, examId: 'desk', date: { $gte: start, $lte: end } };
    if (profileId) query.profileId = profileId;
    const goals = await db.collection('goals').find(query).sort({ date: 1, order: 1, createdAt: 1 }).toArray();
    res.json(goals);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/desk/goals', async (req, res) => {
  try {
    const { text, date, time, endTime, profileId } = req.body;
    const goal = {
      examId: 'desk',
      profileId: profileId || null,
      text,
      date: date || new Date().toISOString().split('T')[0],
      time: time || '',
      endTime: endTime || '',
      completed: false,
      order: Date.now(),
      createdAt: new Date()
    };
    const result = await db.collection('goals').insertOne({ ...goal, updatedAt: new Date() });
    goal._id = result.insertedId;
    res.status(201).json(goal);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/desk/goals/:id', async (req, res) => {
  try {
    const goal = await db.collection('goals').findOne({ deleted: { $ne: true }, _id: new ObjectId(req.params.id) });
    if (!goal) return res.status(404).json({ error: 'Goal not found' });
    await db.collection('goals').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { updatedAt: new Date(),  completed: !goal.completed } }
    );
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/desk/goals/:id/update', async (req, res) => {
  try {
    const updates = {};
    if (req.body.text !== undefined) updates.text = req.body.text;
    if (req.body.date !== undefined) updates.date = req.body.date;
    if (req.body.time !== undefined) updates.time = req.body.time;
    if (req.body.endTime !== undefined) updates.endTime = req.body.endTime;
    await db.collection('goals').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { ...updates, updatedAt: new Date() } }
    );
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/desk/goals/:id', async (req, res) => {
  try {
    await db.collection('goals').updateOne({ _id: new ObjectId(req.params.id) }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/desk/goals/action/reorder', async (req, res) => {
  try {
    const { updates } = req.body;
    if (!updates || !Array.isArray(updates)) return res.status(400).json({ error: 'Updates array is required' });

    await Promise.all(updates.map(u =>
      db.collection('goals').updateOne(
        { _id: new ObjectId(u.id) },
        { $set: { updatedAt: new Date(),  order: u.order } }
      )
    ));

    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── MY DESK — JOURNAL ENTRIES ──────────────────────────────

app.get('/api/desk/entries', async (req, res) => {
  try {
    const query = { deleted: { $ne: true }, examId: 'desk' };
    if (req.query.date) query.date = req.query.date;
    if (req.query.profileId) query.profileId = req.query.profileId;
    const entries = await db.collection('completedEntries').find(query).sort({ order: 1, createdAt: -1 }).toArray();
    res.json(entries);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/desk/entries/range', async (req, res) => {
  try {
    const { start, end, profileId } = req.query;
    const query = { deleted: { $ne: true }, examId: 'desk', date: { $gte: start, $lte: end } };
    if (profileId) query.profileId = profileId;
    const entries = await db.collection('completedEntries').find(query).sort({ date: 1, createdAt: -1 }).toArray();
    res.json(entries);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/desk/entries', async (req, res) => {
  try {
    const { title, content, date, attachments, profileId, pageColor } = req.body;
    const entry = {
      examId: 'desk',
      profileId: profileId || null,
      title: title || 'Untitled',
      content: content || '',
      date: date || new Date().toISOString().split('T')[0],
      attachments: attachments || [],
      pageColor: pageColor || '',
      createdAt: new Date()
    };
    const result = await db.collection('completedEntries').insertOne({ ...entry, updatedAt: new Date() });
    entry._id = result.insertedId;
    res.status(201).json(entry);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Reorder desk entries
app.put('/api/desk/entries/reorder', async (req, res) => {
  try {
    const { updates } = req.body;
    if (!updates || !Array.isArray(updates)) return res.status(400).json({ error: 'Updates array is required' });

    await Promise.all(updates.map(u => 
      db.collection('completedEntries').updateOne(
        { _id: new ObjectId(u.id) },
        { $set: { updatedAt: new Date(),  order: u.order } }
      )
    ));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/desk/entries/:id', async (req, res) => {
  try {
    const updates = {};
    if (req.body.title !== undefined) updates.title = req.body.title;
    if (req.body.content !== undefined) updates.content = req.body.content;
    if (req.body.date !== undefined) updates.date = req.body.date;
    if (req.body.attachments !== undefined) updates.attachments = req.body.attachments;
    if (req.body.pageColor !== undefined) updates.pageColor = req.body.pageColor;
    await db.collection('completedEntries').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { ...updates, updatedAt: new Date() } }
    );
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/desk/entries/:id', async (req, res) => {
  try {
    await db.collection('completedEntries').updateOne({ _id: new ObjectId(req.params.id) }, { $set: { updatedAt: new Date(),  deleted: true, updatedAt: new Date() } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── VAULT API ROUTES ───────────────────────────────────────

async function getVaultKey(masterKey) {
  const encoder = new TextEncoder();
  const keyMaterial = await webcrypto.subtle.importKey(
    'raw',
    encoder.encode(masterKey),
    { name: 'PBKDF2' },
    false,
    ['deriveBits', 'deriveKey']
  );
  return webcrypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: encoder.encode('password-manager-salt'), iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptField(text, key) {
  if (!text) return text;
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const encrypted = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(encrypted), iv.length);
  return Buffer.from(combined).toString('base64');
}

async function decryptField(base64Str, key) {
  if (!base64Str) return base64Str;
  const combined = new Uint8Array(Buffer.from(base64Str, 'base64'));
  const iv = combined.slice(0, 12);
  const encrypted = combined.slice(12);
  const decrypted = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, encrypted);
  return new TextDecoder().decode(decrypted);
}

const VAULT_SENSITIVE_FIELDS = ['password', 'shortPassword', 'shortestPassword', 'email', 'appName', 'url', 'notes', 'userQuote', 'preferredNumbers', 'preferredSymbols', 'extraFull', 'extraShort', 'extraShortest'];

function csvEscapeCell(val) {
  const str = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function parseCsvRows(text) {
  const cleanText = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleanText[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (cleanText[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length < 2) return [];

  const headers = rows[0].map(h => String(h || '').trim().toLowerCase().replace(/[\s_-]+/g, ''));
  const records = [];
  for (let r = 1; r < rows.length; r++) {
    const cols = rows[r];
    if (!cols || cols.every(c => !String(c || '').trim())) continue;
    const obj = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = cols[idx] !== undefined ? String(cols[idx]).trim() : '';
    });
    records.push({
      appName: obj.appname || obj.name || obj.title || obj.service || '',
      url: obj.url || obj.website || obj.loginuri || '',
      email: obj.email || obj.username || obj.loginusername || obj.user || '',
      password: obj.password || obj.loginpassword || obj.pass || '',
      accountType: obj.accounttype || obj.type || '',
      shortPassword: obj.shortpassword || '',
      shortestPassword: obj.shortestpassword || '',
      notes: obj.notes || obj.note || ''
    });
  }
  return records;
}

function normalizeImportedVaultEntry(raw) {
  const entry = { ...raw };
  if (entry.id !== undefined) {
    entry.originalId = entry.id;
    delete entry.id;
  }
  delete entry._id;

  if (!entry.email) entry.email = raw.username || raw.login_username || raw.user || '';
  if (!entry.appName) entry.appName = raw.name || raw.title || raw.service || '';
  if (!entry.url) entry.url = raw.website || raw.login_uri || '';
  if (!entry.notes && raw.note) entry.notes = raw.note;

  if (!entry.accountType) {
    entry.accountType = entry.appName ? 'app' : 'email';
  }
  entry.accountType = ['email', 'app', 'custom'].includes(String(entry.accountType).toLowerCase())
    ? String(entry.accountType).toLowerCase()
    : 'custom';

  for (const field of VAULT_SENSITIVE_FIELDS) {
    if (entry[field] !== undefined && entry[field] !== null) {
      entry[field] = String(entry[field]);
    }
  }
  return entry;
}

function buildVaultMatchKey(entry) {
  const type = String(entry.accountType || 'email').trim().toLowerCase();
  const email = String(entry.email || '').trim().toLowerCase();
  const app = String(entry.appName || '').trim().toLowerCase();
  return `${type}::${email}::${app}`;
}

function looksEncryptedBase64(val) {
  if (!val || typeof val !== 'string' || val.length < 36) return false;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(val) && val.length % 4 === 0;
}

async function tryDecryptFieldsWithKeys(entry, candidateKeys) {
  const activeFields = VAULT_SENSITIVE_FIELDS.filter(f => entry[f]);
  if (activeFields.length === 0) return { decrypted: true, entry };

  for (const key of candidateKeys) {
    if (!key) continue;
    try {
      const clone = { ...entry };
      for (const field of activeFields) {
        clone[field] = await decryptField(clone[field], key);
      }
      return { decrypted: true, entry: clone };
    } catch {
      // Try next key
    }
  }
  return { decrypted: false, entry };
}

app.get('/vault', (req, res) => res.sendFile(path.join(__dirname, 'public', 'vault.html')));

app.post('/api/vault/verify-key', (req, res) => {
  if (req.body.key === process.env.VAULT_MASTER_KEY) res.json({ success: true });
  else res.status(401).json({ error: 'Invalid master key' });
});

function requireVaultKey(req, res, next) {
  const clientKey = req.headers['x-vault-key'] || req.query.key;
  if (!clientKey || clientKey !== process.env.VAULT_MASTER_KEY) {
    return res.status(401).json({ error: 'Unauthorized: Invalid master key' });
  }
  next();
}

app.get('/api/vault/passwords', requireVaultKey, async (req, res) => {
  try {
    const passwords = await db.collection('vault').find({ deleted: { $ne: true } }).toArray();
    const key = await getVaultKey(process.env.VAULT_MASTER_KEY);
    
    // Decrypt fields before sending to client
    for (let p of passwords) {
      for (let field of VAULT_SENSITIVE_FIELDS) {
        if (p[field]) p[field] = await decryptField(p[field], key);
      }
    }
    res.json(passwords);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/vault/passwords', requireVaultKey, async (req, res) => {
  try {
    const entry = { ...req.body, createdAt: new Date(), updatedAt: new Date(), deleted: false };
    const key = await getVaultKey(process.env.VAULT_MASTER_KEY);
    
    for (let field of VAULT_SENSITIVE_FIELDS) {
      if (entry[field]) entry[field] = await encryptField(entry[field], key);
    }
    
    const result = await db.collection('vault').insertOne(entry);
    res.json({ success: true, _id: result.insertedId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/vault/passwords/:id', requireVaultKey, async (req, res) => {
  try {
    const entry = { ...req.body, updatedAt: new Date() };
    delete entry._id;
    const key = await getVaultKey(process.env.VAULT_MASTER_KEY);
    
    for (let field of VAULT_SENSITIVE_FIELDS) {
      if (entry[field]) entry[field] = await encryptField(entry[field], key);
    }
    
    await db.collection('vault').updateOne({ _id: new ObjectId(req.params.id) }, { $set: entry });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/vault/passwords/:id', requireVaultKey, async (req, res) => {
  try {
    await db.collection('vault').updateOne({ _id: new ObjectId(req.params.id) }, { $set: { deleted: true, updatedAt: new Date() } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/vault/export', requireVaultKey, async (req, res) => {
  try {
    const format = String(req.query.format || 'json').toLowerCase();
    const passwords = await db.collection('vault').find({ deleted: { $ne: true } }).toArray();
    const dateStamp = new Date().toISOString().split('T')[0];

    if (format === 'encrypted') {
      const sanitized = passwords.map(({ _id, ...rest }) => ({ ...rest }));
      res.setHeader('Content-Disposition', `attachment; filename="kaizen-vault-encrypted-${dateStamp}.json"`);
      return res.json({
        version: '2.1',
        format: 'kaizen-vault-encrypted',
        encrypted: true,
        exportedAt: new Date(),
        count: sanitized.length,
        passwords: sanitized
      });
    }

    const key = await getVaultKey(process.env.VAULT_MASTER_KEY);
    for (let p of passwords) {
      for (let field of VAULT_SENSITIVE_FIELDS) {
        if (p[field]) p[field] = await decryptField(p[field], key);
      }
    }

    if (format === 'csv') {
      const header = ['name', 'url', 'username', 'password', 'accountType', 'shortPassword', 'shortestPassword', 'notes'];
      const lines = [header.join(',')];
      for (const p of passwords) {
        lines.push([
          p.appName || (p.accountType === 'email' ? p.email : ''),
          p.url || '',
          p.email || '',
          p.password || '',
          p.accountType || 'email',
          p.shortPassword || '',
          p.shortestPassword || '',
          p.notes || ''
        ].map(csvEscapeCell).join(','));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="kaizen-vault-${dateStamp}.csv"`);
      return res.send(lines.join('\r\n'));
    }

    const sanitized = passwords.map(({ _id, ...rest }) => ({ ...rest }));
    res.setHeader('Content-Disposition', `attachment; filename="kaizen-vault-${dateStamp}.json"`);
    res.json({
      version: '2.1',
      format: 'kaizen-vault-plain',
      encrypted: false,
      exportedAt: new Date(),
      count: sanitized.length,
      passwords: sanitized
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Import passwords (supports Kaizen Encrypted/Plain JSON, StormPASS JSON, generic JSON arrays, and Chrome/Bitwarden CSV)
app.post('/api/vault/import', upload.single('file'), async (req, res) => {
  try {
    const authKey = req.headers['x-vault-key'] || req.body?.newMasterPassword;
    if (!authKey || authKey !== process.env.VAULT_MASTER_KEY) {
      return res.status(401).json({ error: 'Unauthorized: Invalid master key' });
    }
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const oldMasterPassword = String(req.body?.oldMasterPassword || '');
    const duplicateMode = req.body?.duplicateMode === 'update' ? 'update' : 'skip';
    const fileData = fs.readFileSync(req.file.path, 'utf8');
    const ext = path.extname(req.file.originalname || '').toLowerCase();

    let rawEntries = [];
    let isExplicitPlain = false;
    let isExplicitEncrypted = false;

    if (ext === '.csv') {
      isExplicitPlain = true;
      rawEntries = parseCsvRows(fileData);
      if (rawEntries.length === 0) {
        return res.status(400).json({ error: 'CSV file is empty or missing valid columns' });
      }
    } else {
      let parsed;
      try {
        parsed = JSON.parse(fileData);
      } catch {
        return res.status(400).json({ error: 'Invalid JSON file format' });
      }

      if (Array.isArray(parsed)) {
        rawEntries = parsed;
      } else if (parsed && Array.isArray(parsed.passwords)) {
        rawEntries = parsed.passwords;
        if (parsed.encrypted === true) isExplicitEncrypted = true;
        else if (parsed.encrypted === false || parsed.version === '2.0') isExplicitPlain = true;
      } else if (parsed && Array.isArray(parsed.items)) {
        // Bitwarden JSON export compatibility
        isExplicitPlain = true;
        rawEntries = parsed.items
          .filter(it => it.login)
          .map(it => ({
            appName: it.name || '',
            email: it.login.username || '',
            password: it.login.password || '',
            url: it.login.uris?.[0]?.uri || '',
            notes: it.notes || '',
            accountType: it.name ? 'app' : 'email'
          }));
      } else {
        return res.status(400).json({ error: 'Unsupported JSON structure (expected { passwords: [...] } or an array)' });
      }
    }

    const newKey = await getVaultKey(process.env.VAULT_MASTER_KEY);
    const oldKey = oldMasterPassword ? await getVaultKey(oldMasterPassword) : null;

    // Fetch and decrypt existing records to check duplicates accurately
    const existingRaw = await db.collection('vault').find({ deleted: { $ne: true } }).toArray();
    const existingByMatchKey = new Map();
    const existingByOriginalId = new Map();
    for (const p of existingRaw) {
      const dec = { ...p };
      for (const field of VAULT_SENSITIVE_FIELDS) {
        if (dec[field]) {
          try { dec[field] = await decryptField(dec[field], newKey); } catch {}
        }
      }
      if (dec.originalId !== undefined && dec.originalId !== null) {
        existingByOriginalId.set(String(dec.originalId), dec);
      }
      existingByMatchKey.set(buildVaultMatchKey(dec), dec);
    }

    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    for (const rawEntry of rawEntries) {
      let entry = normalizeImportedVaultEntry(rawEntry);

      const looksEncrypted =
        isExplicitEncrypted ||
        (!isExplicitPlain && (
          looksEncryptedBase64(entry.password) ||
          looksEncryptedBase64(entry.email) ||
          looksEncryptedBase64(entry.appName)
        ));

      if (looksEncrypted) {
        const candidateKeys = oldKey ? [oldKey, newKey] : [newKey];
        const resDec = await tryDecryptFieldsWithKeys(entry, candidateKeys);
        if (!resDec.decrypted) {
          return res.status(400).json({
            needsOldKey: true,
            error: oldMasterPassword
              ? 'Decryption failed. Check the Backup Master Password.'
              : 'This backup is encrypted. Enter its Backup Master Password to decrypt and import.'
          });
        }
        entry = resDec.entry;
      }

      if (!entry.email && !entry.appName && !entry.password) {
        skippedCount++;
        continue;
      }

      const matchKey = buildVaultMatchKey(entry);
      const matchedExisting =
        (entry.originalId !== undefined && entry.originalId !== null && existingByOriginalId.get(String(entry.originalId))) ||
        existingByMatchKey.get(matchKey);

      if (matchedExisting && duplicateMode === 'skip') {
        skippedCount++;
        continue;
      }

      const docToStore = { ...entry };
      for (const field of VAULT_SENSITIVE_FIELDS) {
        if (docToStore[field]) docToStore[field] = await encryptField(docToStore[field], newKey);
      }

      if (matchedExisting && duplicateMode === 'update') {
        docToStore.updatedAt = new Date();
        await db.collection('vault').updateOne({ _id: matchedExisting._id }, { $set: docToStore });
        updatedCount++;
      } else {
        docToStore.createdAt = new Date(entry.createdAt || Date.now());
        docToStore.updatedAt = new Date();
        docToStore.deleted = false;
        const inserted = await db.collection('vault').insertOne(docToStore);
        const trackingRecord = { ...entry, _id: inserted.insertedId };
        existingByMatchKey.set(matchKey, trackingRecord);
        if (entry.originalId !== undefined && entry.originalId !== null) {
          existingByOriginalId.set(String(entry.originalId), trackingRecord);
        }
        importedCount++;
      }
    }

    res.json({
      success: true,
      importedCount,
      updatedCount,
      skippedCount,
      totalProcessed: rawEntries.length
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    if (req.file?.path && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch {}
    }
  }
});

// ─── SYNC API ROUTES ────────────────────────────────────────

// Get current sync status
app.get('/api/sync/status', async (req, res) => {
  try {
    const status = { ...sync.syncState };
    
    // Get live lastUpdated from primary DB
    if (db) {
      status.primaryLastUpdated = await sync.getLastUpdated(db);
    }
    
    // Get collection counts
    if (db) {
      status.collections = {};
      for (const col of sync.COLLECTIONS) {
        try {
          status.collections[col] = await db.collection(col).countDocuments({ deleted: { $ne: true } });
        } catch {
          status.collections[col] = 0;
        }
      }
    }
    
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get sync ledger
app.get('/api/sync/ledger', async (req, res) => {
  try {
    if (!db) return res.json([]);
    const ledger = await sync.getLedger(db);
    res.json(ledger);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List available snapshots
app.get('/api/sync/snapshots', async (req, res) => {
  try {
    const snapshots = [];
    
    if (localClient) {
      const localSnaps = await sync.listSnapshots(localClient, DB_NAME);
      localSnaps.forEach(s => { s.source = 'local'; });
      snapshots.push(...localSnaps);
    }
    
    if (atlasClient) {
      const atlasSnaps = await sync.listSnapshots(atlasClient, DB_NAME);
      atlasSnaps.forEach(s => { s.source = 'atlas'; });
      snapshots.push(...atlasSnaps);
    }
    
    // Sort all by date, newest first
    snapshots.sort((a, b) => b.date - a.date);
    
    res.json(snapshots);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Manual push to Atlas
app.post('/api/sync/push', async (req, res) => {
  try {
    if (!localDb || !atlasDb) {
      return res.status(400).json({ error: 'Both local and Atlas must be connected for manual push' });
    }
    const result = await sync.manualPush(localDb, atlasDb, localClient, atlasClient, DB_NAME);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Manual pull from Atlas
app.post('/api/sync/pull', async (req, res) => {
  try {
    if (!localDb || !atlasDb) {
      return res.status(400).json({ error: 'Both local and Atlas must be connected for manual pull' });
    }
    const result = await sync.manualPull(localDb, atlasDb, localClient, atlasClient, DB_NAME);
    await syncStudyFilesWithDb(db);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Restore from a snapshot
app.post('/api/sync/restore', async (req, res) => {
  try {
    const { snapshotName, target } = req.body;
    if (!snapshotName) return res.status(400).json({ error: 'snapshotName is required' });
    
    const targetDb = (target === 'atlas' && atlasDb) ? atlasDb : (localDb || db);
    const client = (target === 'atlas' && atlasClient) ? atlasClient : (localClient || atlasClient);
    
    if (!targetDb || !client) {
      return res.status(400).json({ error: 'Target database not available' });
    }
    
    // Snapshot current state before restoring
    await sync.createSnapshot(targetDb, client, DB_NAME);
    
    // Restore
    await sync.restoreSnapshot(snapshotName, targetDb, client);
    await sync.setLastUpdated(targetDb);
    
    // Prune old snapshots
    await sync.pruneSnapshots(client, DB_NAME);
    
    if (targetDb === db) {
      await syncStudyFilesWithDb(db);
    }
    res.json({ success: true, message: `Restored from ${snapshotName}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// Reconnect to databases
app.post('/api/sync/reconnect', async (req, res) => {
  try {
    console.log('\n  🔄 Reconnecting databases...');
    
    // Reload .env variables in case user updated the file
    require('dotenv').config({ override: true });
    
    // Close existing connections
    try { if (localClient) await localClient.close(); } catch {}
    try { if (atlasClient) await atlasClient.close(); } catch {}
    
    localDb = null;
    atlasDb = null;
    localClient = null;
    atlasClient = null;
    db = null;
    sync.syncState.localConnected = false;
    sync.syncState.atlasConnected = false;
    sync.syncState.mode = 'NONE';
    sync.syncState.errors = [];
    
    // Reconnect
    await connectDB();
    
    res.json({ 
      success: true, 
      mode: sync.syncState.mode,
      localConnected: sync.syncState.localConnected,
      atlasConnected: sync.syncState.atlasConnected
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── STUDY APP ROUTES (NOTES & WORKSPACES) ───────────────────

const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac']);

function scanStudyMusicFiles() {
  const found = new Set();
  for (const dir of studyMusicDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const file of fs.readdirSync(dir)) {
        const ext = path.extname(file).toLowerCase();
        if (AUDIO_EXTENSIONS.has(ext)) found.add(file);
      }
    } catch {}
  }
  const files = Array.from(found).sort((a, b) => a.localeCompare(b));
  return {
    files,
    lastUpdated: new Date().toISOString(),
    count: files.length
  };
}

function normalizeStudyVideosInput(rawBody, fallbackName = 'Study Workspace') {
  // Support single-video notes export ({ videoId, videoTitle, videoUrl, notes, folders })
  if (rawBody && rawBody.videoId && Array.isArray(rawBody.notes) && !rawBody.metadata && !rawBody.videos) {
    const folders = Array.isArray(rawBody.folders) ? rawBody.folders.map(String) : [];
    return {
      name: (rawBody.videoTitle || fallbackName || 'Imported Video Notes').toString().trim(),
      folders,
      videosList: [{
        videoId: String(rawBody.videoId),
        videoTitle: rawBody.videoTitle || 'Imported Video',
        videoUrl: rawBody.videoUrl || '',
        folders,
        notes: rawBody.notes,
        lastModified: rawBody.savedAt || new Date().toISOString()
      }],
      lastVideoId: String(rawBody.videoId),
      createdAt: rawBody.savedAt ? new Date(rawBody.savedAt) : new Date()
    };
  }

  // Support legacy { [videoId]: { videoTitle, videoUrl, notes, tags } }
  if (rawBody && !rawBody.metadata && !rawBody.videos && !rawBody.videosList && !rawBody.name && typeof rawBody === 'object') {
    const legacyFolders = new Set();
    const videosList = [];
    for (const [videoId, videoData] of Object.entries(rawBody)) {
      if (!videoData || typeof videoData !== 'object') continue;
      const vFolders = Array.isArray(videoData.folders)
        ? videoData.folders
        : (Array.isArray(videoData.tags) ? videoData.tags : []);
      vFolders.forEach(f => legacyFolders.add(String(f)));
      videosList.push({
        videoId: String(videoData.videoId || videoId),
        videoTitle: videoData.videoTitle || 'Unknown Video',
        videoUrl: videoData.videoUrl || '',
        folders: vFolders.map(String),
        notes: Array.isArray(videoData.notes) ? videoData.notes : [],
        lastModified: videoData.lastModified || new Date().toISOString()
      });
    }
    return {
      name: fallbackName || 'Imported Workspace',
      folders: Array.from(legacyFolders),
      videosList,
      lastVideoId: null,
      createdAt: new Date()
    };
  }

  const name = (rawBody.name || rawBody.metadata?.name || fallbackName || 'Study Workspace').toString().trim() || 'Study Workspace';
  const foldersRaw = Array.isArray(rawBody.folders)
    ? rawBody.folders
    : (Array.isArray(rawBody.metadata?.folders) ? rawBody.metadata.folders : []);
  const folders = Array.from(new Set(foldersRaw.map(f => String(f).trim()).filter(Boolean)));
  const videosSource = rawBody.videosList || rawBody.videos || {};
  const arr = Array.isArray(videosSource) ? videosSource : Object.values(videosSource);

  const videosList = arr
    .filter(v => v && v.videoId)
    .map(v => ({
      videoId: String(v.videoId),
      videoTitle: v.videoTitle || 'Untitled Video',
      videoUrl: v.videoUrl || '',
      folders: Array.isArray(v.folders) ? v.folders.map(String) : [],
      notes: Array.isArray(v.notes)
        ? v.notes.map(n => ({
            timestamp: Number(n.timestamp) || 0,
            content: String(n.content || ''),
            tag: n.tag || 'general',
            customTag: n.customTag || '',
            priority: n.priority || 'medium',
            highlight: n.highlight || 'none',
            createdAt: n.createdAt || new Date().toISOString(),
            ...(n.updatedAt ? { updatedAt: n.updatedAt } : {})
          }))
        : [],
      lastModified: v.lastModified || new Date().toISOString()
    }));

  const createdAtRaw = rawBody.createdAt || rawBody.metadata?.createdAt;
  const createdAt = createdAtRaw ? new Date(createdAtRaw) : new Date();

  return {
    name,
    folders,
    videosList,
    lastVideoId: rawBody.lastVideoId || null,
    createdAt: isNaN(createdAt.getTime()) ? new Date() : createdAt
  };
}

function serializeStudyWorkspace(doc) {
  if (!doc) return null;
  const name = doc.name || doc.metadata?.name || 'Study Workspace';
  const folders = Array.isArray(doc.folders)
    ? doc.folders
    : (Array.isArray(doc.metadata?.folders) ? doc.metadata.folders : []);
  const createdAtIso = doc.createdAt ? new Date(doc.createdAt).toISOString() : new Date().toISOString();
  const updatedAtIso = doc.updatedAt ? new Date(doc.updatedAt).toISOString() : createdAtIso;
  const rawVideos = doc.videosList || doc.videos || [];
  const videosArr = Array.isArray(rawVideos) ? rawVideos : Object.values(rawVideos);
  const videos = {};
  for (const v of videosArr) {
    if (!v || !v.videoId) continue;
    videos[v.videoId] = {
      videoId: v.videoId,
      videoTitle: v.videoTitle || 'Untitled Video',
      videoUrl: v.videoUrl || '',
      notes: Array.isArray(v.notes) ? v.notes : [],
      folders: Array.isArray(v.folders) ? v.folders : [],
      lastModified: v.lastModified || updatedAtIso
    };
  }
  return {
    _id: doc._id,
    name,
    fileName: doc.fileName || `${sanitizeWorkspaceBaseName(name)}.json`,
    folders,
    videos,
    metadata: {
      name,
      folders,
      createdAt: createdAtIso,
      updatedAt: updatedAtIso,
      ...(doc._id ? { workspaceId: String(doc._id) } : {})
    },
    lastVideoId: doc.lastVideoId || null,
    createdAt: createdAtIso,
    updatedAt: updatedAtIso
  };
}

function sanitizeWorkspaceBaseName(name) {
  return String(name || 'workspace')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'workspace';
}

function safeStudyFilePath(fileName) {
  const base = path.basename(String(fileName || ''));
  if (!base || !base.toLowerCase().endsWith('.json')) return null;
  const resolved = path.resolve(studyWorkspacesDir, base);
  const dirResolved = path.resolve(studyWorkspacesDir);
  if (!resolved.startsWith(dirResolved + path.sep)) return null;
  return { fileName: base, fullPath: resolved };
}

function resolveUniqueWorkspaceFileName(name, docId, usedLowerSet) {
  const base = sanitizeWorkspaceBaseName(name);
  let candidate = `${base}.json`;
  if (!usedLowerSet.has(candidate.toLowerCase())) {
    return candidate;
  }
  const suffix = docId ? String(docId).slice(-6) : String(Date.now()).slice(-6);
  candidate = `${base}_${suffix}.json`;
  let counter = 2;
  while (usedLowerSet.has(candidate.toLowerCase())) {
    candidate = `${base}_${suffix}_${counter}.json`;
    counter++;
  }
  return candidate;
}

function writeStudyWorkspaceFile(doc, explicitFileName = null) {
  if (!fs.existsSync(studyWorkspacesDir)) fs.mkdirSync(studyWorkspacesDir, { recursive: true });
  const serialized = serializeStudyWorkspace(doc);
  const targetName = explicitFileName || serialized.fileName;
  const safe = safeStudyFilePath(targetName);
  if (!safe) return null;

  const payload = {
    metadata: serialized.metadata,
    videos: serialized.videos
  };
  fs.writeFileSync(safe.fullPath, JSON.stringify(payload, null, 2));
  return safe.fileName;
}

function deleteStudyWorkspaceFile(fileName) {
  const safe = safeStudyFilePath(fileName);
  if (safe && fs.existsSync(safe.fullPath)) {
    try { fs.unlinkSync(safe.fullPath); } catch {}
  }
}

async function syncStudyFilesWithDb(targetDb) {
  if (!targetDb) return;
  try {
    if (!fs.existsSync(studyWorkspacesDir)) fs.mkdirSync(studyWorkspacesDir, { recursive: true });

    const allDocs = await targetDb.collection('studyWorkspaces').find({}).toArray();
    const docsById = new Map();
    const docsByFileLower = new Map();
    const usedFileLower = new Set();

    for (const doc of allDocs) {
      docsById.set(String(doc._id), doc);
      if (doc.fileName) {
        docsByFileLower.set(doc.fileName.toLowerCase(), doc);
        if (!doc.deleted) usedFileLower.add(doc.fileName.toLowerCase());
      }
    }

    const filesOnDisk = fs.readdirSync(studyWorkspacesDir).filter(f => f.toLowerCase().endsWith('.json'));
    for (const file of filesOnDisk) {
      const safe = safeStudyFilePath(file);
      if (!safe) continue;
      let parsed;
      let stat;
      try {
        stat = fs.statSync(safe.fullPath);
        parsed = JSON.parse(fs.readFileSync(safe.fullPath, 'utf8'));
      } catch {
        continue;
      }

      const workspaceIdMeta = parsed?.metadata?.workspaceId ? String(parsed.metadata.workspaceId) : null;
      let matchedDoc = (workspaceIdMeta && docsById.get(workspaceIdMeta)) || docsByFileLower.get(file.toLowerCase()) || null;

      if (matchedDoc) {
        if (matchedDoc.deleted) {
          const deletedAtMs = new Date(matchedDoc.updatedAt || matchedDoc.createdAt || 0).getTime();
          if (workspaceIdMeta || deletedAtMs >= stat.mtimeMs - 2000) {
            deleteStudyWorkspaceFile(file);
          }
          continue;
        }

        const dbTime = new Date(matchedDoc.updatedAt || matchedDoc.createdAt || 0).getTime();
        const fileTime = stat.mtimeMs;
        if (fileTime > dbTime + 2000) {
          const norm = normalizeStudyVideosInput(parsed, file.replace(/\.json$/i, ''));
          const updatedAt = new Date(fileTime);
          await targetDb.collection('studyWorkspaces').updateOne(
            { _id: matchedDoc._id },
            {
              $set: {
                name: norm.name,
                folders: norm.folders,
                videosList: norm.videosList,
                fileName: file,
                updatedAt
              }
            }
          );
          matchedDoc.name = norm.name;
          matchedDoc.folders = norm.folders;
          matchedDoc.videosList = norm.videosList;
          matchedDoc.fileName = file;
          matchedDoc.updatedAt = updatedAt;
        } else if (dbTime > fileTime + 2000 || !workspaceIdMeta) {
          if (!matchedDoc.fileName) {
            matchedDoc.fileName = file;
            await targetDb.collection('studyWorkspaces').updateOne(
              { _id: matchedDoc._id },
              { $set: { fileName: file } }
            );
          }
          writeStudyWorkspaceFile(matchedDoc, matchedDoc.fileName);
        }
        usedFileLower.add((matchedDoc.fileName || file).toLowerCase());
      } else {
        // Brand-new .json workspace file placed in study-workspaces/
        const norm = normalizeStudyVideosInput(parsed, file.replace(/\.json$/i, ''));
        const now = new Date(stat.mtimeMs || Date.now());
        const newDoc = {
          name: norm.name,
          fileName: file,
          folders: norm.folders,
          videosList: norm.videosList,
          lastVideoId: norm.lastVideoId || null,
          createdAt: norm.createdAt,
          updatedAt: now,
          deleted: false
        };
        const result = await targetDb.collection('studyWorkspaces').insertOne(newDoc);
        newDoc._id = result.insertedId;
        docsById.set(String(newDoc._id), newDoc);
        docsByFileLower.set(file.toLowerCase(), newDoc);
        usedFileLower.add(file.toLowerCase());
        writeStudyWorkspaceFile(newDoc, file);
      }
    }

    // Materialize active DB workspaces that don't yet have a file in study-workspaces/
    for (const doc of allDocs) {
      if (doc.deleted) continue;
      let targetFile = doc.fileName;
      if (!targetFile) {
        targetFile = resolveUniqueWorkspaceFileName(doc.name, doc._id, usedFileLower);
        usedFileLower.add(targetFile.toLowerCase());
        doc.fileName = targetFile;
        await targetDb.collection('studyWorkspaces').updateOne(
          { _id: doc._id },
          { $set: { fileName: targetFile } }
        );
      }
      const safe = safeStudyFilePath(targetFile);
      if (safe && !fs.existsSync(safe.fullPath)) {
        writeStudyWorkspaceFile(doc, targetFile);
      }
    }
  } catch (err) {
    console.error('  ⚠ Study file sync error:', err.message);
  }
}

app.get('/api/study/music', (req, res) => {
  res.json(scanStudyMusicFiles());
});

app.get('/study/music-files.json', (req, res) => {
  res.json(scanStudyMusicFiles());
});

// List workspace JSON files stored in PrepDashboard's study-workspaces/ directory
app.get('/api/study/default-files', async (req, res) => {
  try {
    if (db) {
      await syncStudyFilesWithDb(db);
    }
    if (!fs.existsSync(studyWorkspacesDir)) fs.mkdirSync(studyWorkspacesDir, { recursive: true });
    const files = fs.readdirSync(studyWorkspacesDir).filter(f => f.toLowerCase().endsWith('.json'));

    const items = [];
    for (const file of files) {
      const safe = safeStudyFilePath(file);
      if (!safe) continue;
      try {
        const stat = fs.statSync(safe.fullPath);
        const parsed = JSON.parse(fs.readFileSync(safe.fullPath, 'utf8'));
        const norm = normalizeStudyVideosInput(parsed, file.replace(/\.json$/i, ''));
        const noteCount = norm.videosList.reduce((sum, v) => sum + (v.notes ? v.notes.length : 0), 0);
        items.push({
          fileName: file,
          name: norm.name,
          workspaceId: parsed?.metadata?.workspaceId || null,
          folderCount: norm.folders.length,
          videoCount: norm.videosList.length,
          noteCount,
          updatedAt: parsed?.metadata?.updatedAt || stat.mtime.toISOString(),
          sizeBytes: stat.size
        });
      } catch {}
    }

    items.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    res.json({
      directory: 'study-workspaces',
      mode: sync.syncState.mode,
      dbConnected: !!db,
      atlasConnected: !!atlasDb,
      files: items
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Default Save: Save workspace JSON to study-workspaces/ + DB + sync to Atlas
app.post('/api/study/default-files/save', async (req, res) => {
  try {
    const body = req.body || {};
    const shouldSyncAtlas = body.syncAtlas !== false;
    const normalized = normalizeStudyVideosInput(body);
    const now = new Date();
    let savedDoc = null;
    let fileName = body.fileName || null;

    if (db) {
      const activeDocs = await db.collection('studyWorkspaces').find({ deleted: { $ne: true } }).toArray();
      const requestedId = body._id && ObjectId.isValid(body._id) ? new ObjectId(body._id) : null;
      const existing = requestedId
        ? activeDocs.find(d => String(d._id) === String(requestedId))
        : null;

      const usedLower = new Set(
        activeDocs
          .filter(d => !existing || String(d._id) !== String(existing._id))
          .map(d => (d.fileName || '').toLowerCase())
          .filter(Boolean)
      );

      if (existing) {
        const oldFileName = existing.fileName;
        const resolvedName = resolveUniqueWorkspaceFileName(normalized.name, existing._id, usedLower);
        fileName = resolvedName;

        await db.collection('studyWorkspaces').updateOne(
          { _id: existing._id },
          {
            $set: {
              name: normalized.name,
              fileName,
              folders: normalized.folders,
              videosList: normalized.videosList,
              lastVideoId: normalized.lastVideoId,
              updatedAt: now
            }
          }
        );
        if (oldFileName && oldFileName !== fileName) {
          deleteStudyWorkspaceFile(oldFileName);
        }
        savedDoc = await db.collection('studyWorkspaces').findOne({ _id: existing._id });
      } else {
        const doc = {
          name: normalized.name,
          folders: normalized.folders,
          videosList: normalized.videosList,
          lastVideoId: normalized.lastVideoId,
          createdAt: normalized.createdAt,
          updatedAt: now,
          deleted: false
        };
        const result = await db.collection('studyWorkspaces').insertOne(doc);
        doc._id = result.insertedId;
        fileName = resolveUniqueWorkspaceFileName(normalized.name, doc._id, usedLower);
        doc.fileName = fileName;
        await db.collection('studyWorkspaces').updateOne({ _id: doc._id }, { $set: { fileName } });
        savedDoc = doc;
      }

      fileName = writeStudyWorkspaceFile(savedDoc, fileName);
    } else {
      const fallbackFile = fileName && safeStudyFilePath(fileName)
        ? safeStudyFilePath(fileName).fileName
        : `${sanitizeWorkspaceBaseName(normalized.name)}.json`;
      savedDoc = {
        name: normalized.name,
        fileName: fallbackFile,
        folders: normalized.folders,
        videosList: normalized.videosList,
        lastVideoId: normalized.lastVideoId,
        createdAt: normalized.createdAt,
        updatedAt: now
      };
      fileName = writeStudyWorkspaceFile(savedDoc, fallbackFile);
    }

    let atlasSync = { synced: false, mode: sync.syncState.mode };
    if (shouldSyncAtlas && localDb && atlasDb) {
      atlasSync = await sync.syncStudyWorkspacesWithAtlas(localDb, atlasDb);
      await syncStudyFilesWithDb(db);
      if (savedDoc?._id) {
        const refreshed = await db.collection('studyWorkspaces').findOne({ _id: savedDoc._id });
        if (refreshed) savedDoc = refreshed;
      }
    } else if (db && sync.syncState.mode === 'ATLAS_ONLY') {
      atlasSync = { synced: true, mode: 'ATLAS_ONLY', atlasConnected: true };
    } else if (db) {
      await sync.setLastUpdated(db).catch(() => {});
    }

    res.json({
      success: true,
      directory: 'study-workspaces',
      fileName,
      atlasSynced: !!atlasSync.synced,
      mode: sync.syncState.mode,
      workspace: serializeStudyWorkspace(savedDoc)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Default Load: Load a workspace JSON file from study-workspaces/, import/update DB, and optionally sync Atlas
app.post('/api/study/default-files/load', async (req, res) => {
  try {
    const { fileName, syncAtlas } = req.body || {};
    const safe = safeStudyFilePath(fileName);
    if (!safe || !fs.existsSync(safe.fullPath)) {
      return res.status(404).json({ error: 'Workspace file not found in study-workspaces' });
    }

    const parsed = JSON.parse(fs.readFileSync(safe.fullPath, 'utf8'));
    const norm = normalizeStudyVideosInput(parsed, safe.fileName.replace(/\.json$/i, ''));
    const stat = fs.statSync(safe.fullPath);
    let doc = {
      name: norm.name,
      fileName: safe.fileName,
      folders: norm.folders,
      videosList: norm.videosList,
      lastVideoId: norm.lastVideoId,
      createdAt: norm.createdAt,
      updatedAt: new Date(stat.mtimeMs || Date.now()),
      deleted: false
    };

    let atlasSynced = false;
    if (db) {
      const workspaceIdMeta = parsed?.metadata?.workspaceId && ObjectId.isValid(parsed.metadata.workspaceId)
        ? new ObjectId(parsed.metadata.workspaceId)
        : null;
      let existing = workspaceIdMeta
        ? await db.collection('studyWorkspaces').findOne({ deleted: { $ne: true }, _id: workspaceIdMeta })
        : null;
      if (!existing) {
        existing = await db.collection('studyWorkspaces').findOne({ deleted: { $ne: true }, fileName: safe.fileName });
      }

      if (existing) {
        const dbTime = new Date(existing.updatedAt || existing.createdAt || 0).getTime();
        if (stat.mtimeMs > dbTime + 2000) {
          await db.collection('studyWorkspaces').updateOne(
            { _id: existing._id },
            {
              $set: {
                name: doc.name,
                fileName: safe.fileName,
                folders: doc.folders,
                videosList: doc.videosList,
                updatedAt: doc.updatedAt
              }
            }
          );
          doc = await db.collection('studyWorkspaces').findOne({ _id: existing._id });
        } else {
          doc = existing;
        }
      } else {
        const result = await db.collection('studyWorkspaces').insertOne(doc);
        doc._id = result.insertedId;
        writeStudyWorkspaceFile(doc, safe.fileName);
      }

      if (syncAtlas !== false && localDb && atlasDb) {
        const syncRes = await sync.syncStudyWorkspacesWithAtlas(localDb, atlasDb);
        atlasSynced = !!syncRes.synced;
        await syncStudyFilesWithDb(db);
        const refreshed = await db.collection('studyWorkspaces').findOne({ _id: doc._id });
        if (refreshed) doc = refreshed;
      } else if (sync.syncState.mode === 'ATLAS_ONLY') {
        atlasSynced = true;
      }
    }

    res.json({
      success: true,
      directory: 'study-workspaces',
      fileName: safe.fileName,
      atlasSynced,
      mode: sync.syncState.mode,
      workspace: serializeStudyWorkspace(doc)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete a workspace file from study-workspaces/ (and soft-delete in DB + Atlas)
app.delete('/api/study/default-files/:fileName', async (req, res) => {
  try {
    const safe = safeStudyFilePath(req.params.fileName);
    if (!safe) return res.status(400).json({ error: 'Invalid workspace filename' });

    let workspaceIdMeta = null;
    if (fs.existsSync(safe.fullPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(safe.fullPath, 'utf8'));
        if (parsed?.metadata?.workspaceId && ObjectId.isValid(parsed.metadata.workspaceId)) {
          workspaceIdMeta = new ObjectId(parsed.metadata.workspaceId);
        }
      } catch {}
    }

    deleteStudyWorkspaceFile(safe.fileName);

    let atlasSynced = false;
    if (db) {
      const query = workspaceIdMeta
        ? { _id: workspaceIdMeta }
        : { fileName: safe.fileName, deleted: { $ne: true } };
      await db.collection('studyWorkspaces').updateMany(query, {
        $set: { deleted: true, updatedAt: new Date() }
      });

      if (localDb && atlasDb) {
        const syncRes = await sync.syncStudyWorkspacesWithAtlas(localDb, atlasDb);
        atlasSynced = !!syncRes.synced;
      } else if (sync.syncState.mode === 'ATLAS_ONLY') {
        atlasSynced = true;
      } else {
        await sync.setLastUpdated(db).catch(() => {});
      }
    }

    res.json({ success: true, atlasSynced, mode: sync.syncState.mode });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Explicit bi-directional sync between study-workspaces/, local MongoDB, and Atlas
app.post('/api/study/sync', async (req, res) => {
  try {
    if (!db) {
      return res.status(503).json({ error: 'Database not connected', mode: sync.syncState.mode });
    }
    await syncStudyFilesWithDb(db);
    let syncRes = { synced: false, mode: sync.syncState.mode, atlasConnected: !!atlasDb };
    if (localDb && atlasDb) {
      syncRes = await sync.syncStudyWorkspacesWithAtlas(localDb, atlasDb);
      await syncStudyFilesWithDb(db);
    } else if (sync.syncState.mode === 'ATLAS_ONLY') {
      syncRes = { synced: true, mode: 'ATLAS_ONLY', atlasConnected: true };
    }
    const docs = await db.collection('studyWorkspaces')
      .find({ deleted: { $ne: true } })
      .sort({ updatedAt: -1, createdAt: -1 })
      .toArray();
    res.json({
      success: true,
      directory: 'study-workspaces',
      atlasSynced: !!syncRes.synced,
      mode: sync.syncState.mode,
      workspaces: docs.map(serializeStudyWorkspace)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/study/workspaces', async (req, res) => {
  try {
    await syncStudyFilesWithDb(db);
    const docs = await db.collection('studyWorkspaces')
      .find({ deleted: { $ne: true } })
      .sort({ updatedAt: -1, createdAt: -1 })
      .toArray();
    res.json(docs.map(serializeStudyWorkspace));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/study/workspaces/:id', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Invalid workspace ID' });
    const doc = await db.collection('studyWorkspaces').findOne({ deleted: { $ne: true }, _id: new ObjectId(req.params.id) });
    if (!doc) return res.status(404).json({ error: 'Workspace not found' });
    res.json(serializeStudyWorkspace(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/study/workspaces/:id/export', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Invalid workspace ID' });
    const doc = await db.collection('studyWorkspaces').findOne({ deleted: { $ne: true }, _id: new ObjectId(req.params.id) });
    if (!doc) return res.status(404).json({ error: 'Workspace not found' });
    const serialized = serializeStudyWorkspace(doc);
    res.json({
      metadata: serialized.metadata,
      videos: serialized.videos
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/study/workspaces', async (req, res) => {
  try {
    const normalized = normalizeStudyVideosInput(req.body || {});
    const now = new Date();
    const activeDocs = await db.collection('studyWorkspaces').find({ deleted: { $ne: true } }).toArray();
    const usedLower = new Set(activeDocs.map(d => (d.fileName || '').toLowerCase()).filter(Boolean));

    const doc = {
      name: normalized.name,
      folders: normalized.folders,
      videosList: normalized.videosList,
      lastVideoId: normalized.lastVideoId,
      createdAt: normalized.createdAt,
      updatedAt: now,
      deleted: false
    };
    const result = await db.collection('studyWorkspaces').insertOne(doc);
    doc._id = result.insertedId;
    doc.fileName = resolveUniqueWorkspaceFileName(doc.name, doc._id, usedLower);
    await db.collection('studyWorkspaces').updateOne({ _id: doc._id }, { $set: { fileName: doc.fileName } });
    writeStudyWorkspaceFile(doc, doc.fileName);

    res.status(201).json(serializeStudyWorkspace(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/study/workspaces/:id', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Invalid workspace ID' });
    const workspaceId = new ObjectId(req.params.id);
    const existing = await db.collection('studyWorkspaces').findOne({ deleted: { $ne: true }, _id: workspaceId });
    if (!existing) return res.status(404).json({ error: 'Workspace not found' });

    const updates = { updatedAt: new Date() };
    const oldFileName = existing.fileName;
    if (req.body.name !== undefined || req.body.metadata?.name !== undefined) {
      const nextName = (req.body.name ?? req.body.metadata?.name ?? existing.name).toString().trim();
      if (nextName) updates.name = nextName;
    }
    if (req.body.folders !== undefined || req.body.metadata?.folders !== undefined) {
      const rawFolders = req.body.folders ?? req.body.metadata?.folders;
      if (Array.isArray(rawFolders)) {
        updates.folders = Array.from(new Set(rawFolders.map(f => String(f).trim()).filter(Boolean)));
      }
    }
    if (req.body.videos !== undefined || req.body.videosList !== undefined) {
      const normalized = normalizeStudyVideosInput({
        name: updates.name || existing.name,
        folders: updates.folders || existing.folders,
        videos: req.body.videos,
        videosList: req.body.videosList
      });
      updates.videosList = normalized.videosList;
    }
    if (req.body.lastVideoId !== undefined) {
      updates.lastVideoId = req.body.lastVideoId || null;
    }

    const activeDocs = await db.collection('studyWorkspaces').find({ deleted: { $ne: true }, _id: { $ne: workspaceId } }).toArray();
    const usedLower = new Set(activeDocs.map(d => (d.fileName || '').toLowerCase()).filter(Boolean));
    const desiredName = updates.name || existing.name;
    if (!oldFileName || (updates.name && updates.name !== existing.name)) {
      updates.fileName = resolveUniqueWorkspaceFileName(desiredName, workspaceId, usedLower);
    }

    await db.collection('studyWorkspaces').updateOne({ _id: workspaceId }, { $set: updates });
    const updated = await db.collection('studyWorkspaces').findOne({ _id: workspaceId });
    if (oldFileName && updated.fileName && oldFileName !== updated.fileName) {
      deleteStudyWorkspaceFile(oldFileName);
    }
    writeStudyWorkspaceFile(updated, updated.fileName);

    res.json(serializeStudyWorkspace(updated));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/study/workspaces/:id', async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Invalid workspace ID' });
    const workspaceId = new ObjectId(req.params.id);
    const existing = await db.collection('studyWorkspaces').findOne({ _id: workspaceId });
    await db.collection('studyWorkspaces').updateOne(
      { _id: workspaceId },
      { $set: { deleted: true, updatedAt: new Date() } }
    );
    if (existing?.fileName) {
      deleteStudyWorkspaceFile(existing.fileName);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── SPA FALLBACK ───────────────────────────────────────────


app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/desk', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/study', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'study.html'));
});

app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});

app.get('/sync', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'sync.html'));
});

// ─── GRACEFUL SHUTDOWN ──────────────────────────────────────

let isShuttingDown = false;

async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  
  console.log(`\n\n  ⏻ Received ${signal} — shutting down gracefully...`);
  
  // Push to Atlas if in DUAL mode
  if (sync.syncState.mode === 'DUAL' && localDb && atlasDb) {
    await sync.pushOnShutdown(localDb, atlasDb, localClient, atlasClient, DB_NAME);
  } else {
    console.log('  ⊘ Not in DUAL mode — skipping Atlas push');
  }
  
  // Close connections
  console.log('  Closing database connections...');
  try { if (localClient) await localClient.close(); } catch {}
  try { if (atlasClient) await atlasClient.close(); } catch {}
  
  console.log('  ✓ Kaizen shut down cleanly\n');
  process.exit(0);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGHUP', () => gracefulShutdown('SIGHUP'));

// ─── START ──────────────────────────────────────────────────

const readline = require('readline');
const { exec } = require('child_process');

function openBrowser(port) {
  const url = `http://localhost:${port}`;
  const platform = process.platform;
  let command;
  if (platform === 'win32') {
    command = `start ${url}`;
  } else if (platform === 'darwin') {
    command = `open ${url}`;
  } else {
    command = `xdg-open ${url}`;
  }
  exec(command, () => {});
}

function startServer(port) {
  const currentPort = parseInt(port, 10);
  const server = app.listen(currentPort, () => {
    console.log(`\n  Kaizen is running at http://localhost:${currentPort}`);
    console.log(`  Close this terminal or press Ctrl+C to stop the server.\n`);
    if (!process.env.NO_OPEN_BROWSER) {
      setTimeout(() => openBrowser(currentPort), 1000);
    }
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`\n  ⚠ Port ${currentPort} is already occupied.`);
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
      });
      rl.question(`  Do you want to use another port? (y/n): `, (answer) => {
        rl.close();
        if (answer.trim().toLowerCase() === 'y') {
          startServer(currentPort + 1);
        } else {
          console.log('\n  Exiting...');
          process.exit(1);
        }
      });
    } else {
      console.error(err);
      process.exit(1);
    }
  });
}

connectDB().then(() => {
  startServer(PORT);
});
