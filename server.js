require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BUCKET_NAME = 'study-materials';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF files are allowed'));
    }
  }
});

function requireAdmin(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing token' });
  }
  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.role !== 'admin') {
      return res.status(403).json({ error: 'Forbidden' });
    }
    req.admin = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

app.get('/', (req, res) => {
  res.json({ status: 'Study Materials API is running' });
});

app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body;
  if (
    username === process.env.ADMIN_USERNAME &&
    password === process.env.ADMIN_PASSWORD
  ) {
    const token = jwt.sign({ role: 'admin', username }, process.env.JWT_SECRET, {
      expiresIn: '12h'
    });
    return res.json({ token });
  }
  return res.status(401).json({ error: 'Invalid admin credentials' });
});

app.get('/api/materials', async (req, res) => {
  try {
    const { subject, search } = req.query;
    let query = supabase
      .from('study_pdfs')
      .select('*')
      .order('created_at', { ascending: false });

    if (subject && subject !== 'All') {
      query = query.eq('subject', subject);
    }
    if (search && search.trim() !== '') {
      query = query.or(
        `title.ilike.%${search.trim()}%,topic.ilike.%${search.trim()}%,description.ilike.%${search.trim()}%`
      );
    }

    const { data, error } = await query;
    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/materials', requireAdmin, upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please attach a PDF file' });
    }

    const { title, subject, topic, doc_type, description } = req.body;
    if (!title || !subject || !topic || !doc_type) {
      return res.status(400).json({ error: 'Title, subject, topic, and document type are required' });
    }

    const safeName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `${subject.toLowerCase().replace(/\s+/g, '-')}/${Date.now()}_${safeName}`;

    const { error: uploadError } = await supabase.storage
      .from(BUCKET_NAME)
      .upload(storagePath, req.file.buffer, {
        contentType: 'application/pdf',
        upsert: false
      });

    if (uploadError) throw uploadError;

    const { data: urlData } = supabase.storage
      .from(BUCKET_NAME)
      .getPublicUrl(storagePath);

    const { data: inserted, error: dbError } = await supabase
      .from('study_pdfs')
      .insert([
        {
          title,
          subject,
          topic,
          doc_type,
          description: description || '',
          file_name: req.file.originalname,
          file_size: req.file.size,
          storage_path: storagePath,
          public_url: urlData.publicUrl
        }
      ])
      .select()
      .single();

    if (dbError) throw dbError;
    res.status(201).json(inserted);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/materials/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { data: item, error: fetchError } = await supabase
      .from('study_pdfs')
      .select('storage_path')
      .eq('id', id)
      .single();

    if (fetchError || !item) {
      return res.status(404).json({ error: 'Material not found' });
    }

    await supabase.storage.from(BUCKET_NAME).remove([item.storage_path]);
    const { error: delError } = await supabase.from('study_pdfs').delete().eq('id', id);
    if (delError) throw delError;

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
