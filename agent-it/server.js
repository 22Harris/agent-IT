const express = require('express');
const app = express();
app.use(express.json());

app.post('/api/it-report', (req, res) => {
    console.log("📩 Nouveau rapport reçu :", req.body);
    res.json({ message: 'Data received' });
});

app.listen(3000, () => {
    console.log('🚀 API listen to http://localhost:3000');
});
