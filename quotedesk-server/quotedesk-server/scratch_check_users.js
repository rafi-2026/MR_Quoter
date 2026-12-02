const { getDb } = require('./db.js');
setTimeout(async () => {
  const db = getDb();
  console.log('Users in DB:');
  if (db && db.users) {
    console.log(db.users.map(u => ({ id: u.id, username: u.username, email: u.email, role: u.role, companyId: u.companyId })));
  } else {
    console.log('No users or db is null');
  }
  process.exit(0);
}, 500);
