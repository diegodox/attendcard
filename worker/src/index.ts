import { Hono } from 'hono'

type Env = {
  DB: D1Database
}

type MemberRow = {
  id: number
  name: string
  created_at: string
}

type WeekDataRow = {
  member_id: number
  member_name: string
  member_created_at: string
  day_of_week: number | null
  default_status: string | null
  attendance_date: string | null
  attendance_status: string | null
}

const DAY_NAMES = ['月', '火', '水', '木', '金']
const JST_OFFSET_MS = 9 * 60 * 60 * 1000

// Returns a Date whose .getHours()/.getDate()/.getDay() reflect JST.
// Note: .getTime() is 9h ahead of actual UTC — use only for date-part operations.
function getJSTNow(): Date {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Tokyo' }))
}

function formatDate(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function calculateWeekDates(): { dayName: string; dateString: string }[] {
  const nowJST = getJSTNow()
  const currentDay = nowJST.getDay()

  const currentDate = new Date(nowJST)
  if (currentDay === 0) {
    currentDate.setDate(nowJST.getDate() + 1)
  } else if (currentDay === 6) {
    currentDate.setDate(nowJST.getDate() + 2)
  }

  const dates: { dayName: string; dateString: string }[] = []
  let daysCollected = 0

  while (daysCollected < 5) {
    const dayOfWeek = currentDate.getDay()
    if (dayOfWeek >= 1 && dayOfWeek <= 5) {
      dates.push({
        dayName: DAY_NAMES[dayOfWeek - 1],
        dateString: formatDate(currentDate),
      })
      daysCollected++
    }
    currentDate.setDate(currentDate.getDate() + 1)
  }

  return dates
}

async function getWeekData(db: D1Database) {
  const dates = calculateWeekDates()
  const dateStrings = dates.map(d => d.dateString)

  const placeholders = dateStrings.map(() => '?').join(',')
  const query = `
    SELECT
      m.id as member_id,
      m.name as member_name,
      m.created_at as member_created_at,
      md.day_of_week,
      md.default_status,
      a.date as attendance_date,
      a.status as attendance_status
    FROM members m
    LEFT JOIN member_defaults md ON m.id = md.member_id
    LEFT JOIN attendance a ON m.id = a.member_id
      AND a.date IN (${placeholders})
    ORDER BY m.created_at ASC, md.day_of_week ASC
  `

  const { results } = await db.prepare(query).bind(...dateStrings).all<WeekDataRow>()

  const membersMap = new Map<number, MemberRow>()
  const attendanceMap = new Map<string, string | null>()
  const defaultsMap = new Map<string, string | null>()

  for (const row of results) {
    const memberId = row.member_id

    if (!membersMap.has(memberId)) {
      membersMap.set(memberId, {
        id: memberId,
        name: row.member_name,
        created_at: row.member_created_at,
      })
    }

    if (row.attendance_date) {
      attendanceMap.set(`${memberId}-${row.attendance_date}`, row.attendance_status)
    }

    if (row.day_of_week !== null) {
      defaultsMap.set(`${memberId}-${row.day_of_week}`, row.default_status)
    }
  }

  const members = Array.from(membersMap.values())
  const weekData: Record<string, unknown> = {}

  for (const { dayName, dateString } of dates) {
    const dayIndex = DAY_NAMES.indexOf(dayName) + 1

    weekData[dayName] = {
      day: dayName,
      date: dateString,
      members: members.map(member => {
        const currentStatus = attendanceMap.get(`${member.id}-${dateString}`) ?? null
        const defaultStatus = defaultsMap.get(`${member.id}-${dayIndex}`) ?? null
        const appliedStatus = currentStatus === null ? defaultStatus : currentStatus

        return {
          ...member,
          status: appliedStatus,
          originalStatus: currentStatus,
          defaultStatus,
        }
      }),
    }
  }

  return { members, weekData }
}

const app = new Hono<{ Bindings: Env }>()

// Security and cache headers for all API responses
app.use('/api/*', async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('X-Frame-Options', 'DENY')
  c.header('X-XSS-Protection', '1; mode=block')
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin')
  c.header('Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'self';"
  )
  c.header('Cache-Control', 'no-cache, no-store, must-revalidate')
  c.header('Pragma', 'no-cache')
  c.header('Expires', '0')
})

app.get('/api/attendance/week', async (c) => {
  try {
    const weekData = await getWeekData(c.env.DB)
    return c.json(weekData)
  } catch {
    return c.json({ error: 'Failed to fetch week data' }, 500)
  }
})

app.post('/api/attendance/weekly', async (c) => {
  try {
    const body = await c.req.json<{ dayName: string; memberId: number; status: string | null }>()
    const { dayName, memberId, status } = body

    if (!dayName || !memberId) {
      return c.json({ error: 'dayName and memberId are required' }, 400)
    }

    if (!DAY_NAMES.includes(dayName)) {
      return c.json({ error: 'Invalid day name' }, 400)
    }

    const dates = calculateWeekDates()
    const targetEntry = dates.find(d => d.dayName === dayName)

    if (!targetEntry) {
      return c.json({ error: 'Could not calculate target date' }, 400)
    }

    const dateString = targetEntry.dateString

    if (status === null) {
      await c.env.DB.prepare('DELETE FROM attendance WHERE member_id = ? AND date = ?')
        .bind(memberId, dateString)
        .run()
    } else {
      await c.env.DB.prepare('INSERT OR REPLACE INTO attendance (member_id, date, status) VALUES (?, ?, ?)')
        .bind(memberId, dateString, status)
        .run()
    }

    return c.json({ success: true })
  } catch {
    return c.json({ error: 'Failed to update attendance' }, 500)
  }
})

app.post('/api/member-defaults', async (c) => {
  try {
    const body = await c.req.json<{ memberId: number; dayName: string; status: string }>()
    const { memberId, dayName, status } = body

    if (!memberId || !dayName) {
      return c.json({ error: 'memberId and dayName are required' }, 400)
    }

    const dayIndex = DAY_NAMES.indexOf(dayName) + 1
    if (dayIndex === 0) {
      return c.json({ error: 'Invalid day name' }, 400)
    }

    if (status === 'remove') {
      await c.env.DB.prepare('DELETE FROM member_defaults WHERE member_id = ? AND day_of_week = ?')
        .bind(memberId, dayIndex)
        .run()
    } else {
      const dbStatus = status === 'pending' ? null : status
      await c.env.DB.prepare('INSERT OR REPLACE INTO member_defaults (member_id, day_of_week, default_status) VALUES (?, ?, ?)')
        .bind(memberId, dayIndex, dbStatus)
        .run()
    }

    return c.json({ success: true })
  } catch {
    return c.json({ error: 'Failed to update member default' }, 500)
  }
})

app.get('/api/members', async (c) => {
  try {
    const { results } = await c.env.DB.prepare('SELECT * FROM members ORDER BY created_at ASC').all<MemberRow>()
    return c.json(results)
  } catch {
    return c.json({ error: 'Failed to fetch members' }, 500)
  }
})

app.post('/api/members', async (c) => {
  try {
    const body = await c.req.json<{ name: string }>()
    const { name } = body

    if (!name || typeof name !== 'string') {
      return c.json({ error: 'Name is required and must be a string' }, 400)
    }

    const trimmedName = name.trim()
    if (trimmedName.length === 0) {
      return c.json({ error: 'Name cannot be empty' }, 400)
    }

    if (trimmedName.length > 50) {
      return c.json({ error: 'Name cannot exceed 50 characters' }, 400)
    }

    const sanitizedName = trimmedName.replace(/[<>"'&]/g, '')

    let memberId: number
    try {
      const result = await c.env.DB.prepare('INSERT INTO members (name) VALUES (?)').bind(sanitizedName).run()
      memberId = result.meta.last_row_id as number
    } catch (e) {
      if (e instanceof Error && e.message.includes('UNIQUE')) {
        return c.json({ error: 'Member name already exists' }, 409)
      }
      throw e
    }

    // Add default settings for all weekdays
    await c.env.DB.batch(
      [1, 2, 3, 4, 5].map(day =>
        c.env.DB.prepare('INSERT INTO member_defaults (member_id, day_of_week, default_status) VALUES (?, ?, ?)')
          .bind(memberId, day, null)
      )
    )

    return c.json({ id: memberId, name: sanitizedName })
  } catch {
    return c.json({ error: 'Database error' }, 500)
  }
})

app.delete('/api/members/:id', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10)
    if (isNaN(id) || id <= 0) {
      return c.json({ error: 'Invalid member ID' }, 400)
    }

    const member = await c.env.DB.prepare('SELECT id FROM members WHERE id = ?').bind(id).first()
    if (!member) {
      return c.json({ error: 'Member not found' }, 404)
    }

    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM attendance WHERE member_id = ?').bind(id),
      c.env.DB.prepare('DELETE FROM member_defaults WHERE member_id = ?').bind(id),
      c.env.DB.prepare('DELETE FROM members WHERE id = ?').bind(id),
    ])

    return c.json({ success: true })
  } catch {
    return c.json({ error: 'Database error' }, 500)
  }
})

app.post('/api/attendance/reset', async (c) => {
  try {
    const today = formatDate(getJSTNow())
    const result = await c.env.DB.prepare('DELETE FROM attendance WHERE date = ?').bind(today).run()
    return c.json({ success: true, deletedRecords: result.meta.changes, date: today })
  } catch {
    return c.json({ error: 'Failed to reset attendance' }, 500)
  }
})

app.get('/api/next-reset', async (c) => {
  const nowJST = getJSTNow()
  const nextResetJST = new Date(nowJST)
  nextResetJST.setHours(13, 0, 0, 0)

  if (nowJST >= nextResetJST) {
    nextResetJST.setDate(nextResetJST.getDate() + 1)
  }

  // getJSTNow() timestamps are 9h ahead of UTC; subtract to get actual UTC
  const nextResetUTC = new Date(nextResetJST.getTime() - JST_OFFSET_MS)

  return c.json({
    nextReset: nextResetUTC.toISOString(),
    nextResetJST: nextResetJST.toLocaleString('ja-JP'),
    timeUntilReset: nextResetUTC.getTime() - Date.now(),
  })
})

app.get('/mobile', (c) => {
  const html = `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>AttendCard Mobile</title>
    <style>
        body { font-family: Arial; margin: 0; padding: 20px; background: #667eea; color: white; }
        .card { background: white; color: black; padding: 20px; margin: 10px 0; border-radius: 10px; }
        .btn { background: #667eea; color: white; border: none; padding: 10px 20px; border-radius: 5px; margin: 5px; }
    </style>
</head>
<body>
    <h1>AttendCard Mobile</h1>
    <div class="card">
        <h2>今日の出席</h2>
        <button class="btn" onclick="window.location.href='/'">フル版へ</button>
    </div>
    <script>
        console.log('Mobile page loaded');
    </script>
</body>
</html>`
  return c.html(html)
})

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const today = formatDate(getJSTNow())
    await env.DB.prepare('DELETE FROM attendance WHERE date = ?').bind(today).run()
  },
}
