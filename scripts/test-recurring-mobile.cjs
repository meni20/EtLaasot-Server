// Focused DEV integration check. Creates scoped fixtures with existing users and removes them.
const assert = require('node:assert/strict');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../src/app.module');
const {
  RecurringService,
} = require('../src/modules/recurring/recurring.module');
const ActivityService =
  require('../src/modules/activity/activity.service').default;
const {
  sessionDate,
} = require('../src/modules/recurring/recurring-session.service');
const { Sequelize } = require('sequelize-typescript');
const { randomUUID } = require('node:crypto');
(async () => {
  assert.equal(
    new URL(process.env.SUPABASE_URL).hostname,
    'vlysppqfozfiwcmsyban.supabase.co',
  );
  assert.equal(process.env.DB_USER, 'etlaasot_app.vlysppqfozfiwcmsyban');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  const recurring = app.get(RecurringService),
    activities = app.get(ActivityService),
    db = app.get(Sequelize);
  const admin = { roles: [{ roleId: 10001 }] };
  const fixtures = [];
  try {
    const [people] = await db.query(
      `SELECT b.id AS branch,v.id AS volunteer,t.id AS trainee FROM mentor_assignment p JOIN branch b ON b.id=p."branchId" JOIN public."user" v ON v.id=p."mentorId" AND v.is_active=true AND v."deletedAt" IS NULL JOIN user_roles vr ON vr."userId"=v.id AND vr."roleId"=1 AND vr."deletedAt" IS NULL JOIN public."user" t ON t.id=p."traineeId" AND t.is_active=true AND t."deletedAt" IS NULL JOIN user_roles tr ON tr."userId"=t.id AND tr."roleId"=2 AND tr."deletedAt" IS NULL WHERE p."isActive"=true AND p."deletedAt" IS NULL AND b."deletedAt" IS NULL AND NOT EXISTS(SELECT 1 FROM volunteer_activity a WHERE a.volunteer_id=v.id AND a.status='ACTIVE') LIMIT 1`,
      { type: 'SELECT' },
    );
    assert.ok(people, 'Existing eligible users required');
    const actor = {
      userId: people.volunteer,
      roles: [{ roleId: 1, branchId: people.branch }],
    };
    const date = sessionDate(),
      year = Number(date.slice(0, 4));
    const make = async (activityYear = year) => {
      const { id } = await recurring.save(admin, {
        branchId: people.branch,
        year: activityYear,
        name: `DEV integration ${randomUUID()}`,
        weekday: 1,
        kind: 'playroom',
        archived: false,
      });
      fixtures.push(id);
      await recurring.action(admin, id, {
        action: 'register',
        userId: people.volunteer,
      });
      await recurring.action(admin, id, {
        action: 'register',
        userId: people.trainee,
      });
      assert.equal((await recurring.detail(admin, id)).participants.paired.length, 0,
        'Permanent assignments work without manual container event pairings');
      return id;
    };
    const first = await make(),
      second = await make();
    const eligible = await activities.eligibleRecurring(actor);
    assert.ok(
      eligible.some((row) => row.id === first) &&
        eligible.some((row) => row.id === second),
    );
    const request = {
      recurringActivityId: first,
      traineeId: people.trainee,
      requestId: randomUUID(),
      confirmTrainee: false,
    };
    const [, report, retry] = await Promise.all([
      recurring.action(admin, first, { action: 'session', date }),
      activities.startActivity(actor, request),
      activities.startActivity(actor, request),
    ]);
    assert.equal(report.id, retry.id);
    const read = () =>
      recurring.action(admin, first, { action: 'session-read', date });
    let attendance = await read();
    assert.equal(
      attendance.find((row) => row.userId === people.volunteer).checkedIn,
      true,
    );
    assert.equal(
      attendance.find((row) => row.userId === people.trainee).checkedIn,
      false,
    );
    assert.equal(
      attendance.find((row) => row.userId === people.volunteer).reports.length,
      1,
    );
    assert.ok(
      attendance.find((row) => row.userId === people.volunteer).pairedTrainee,
    );
    await assert.rejects(
      activities.startActivity(actor, {
        ...request,
        requestId: randomUUID(),
        recurringActivityId: second,
      }),
    );
    assert.equal((await recurring.detail(admin, second)).sessions.length, 0);
    await recurring.action(admin, first, {
      action: 'attendance',
      date,
      userId: people.volunteer,
      present: false,
    });
    await activities.endActivity(actor, report.id, {
      notes: 'DEV integration',
    });
    const endedAgain = await activities.endActivity(actor, report.id, {
      notes: 'must not overwrite',
    });
    assert.equal(endedAgain.notes, 'DEV integration');
    assert.equal(
      (await activities.startActivity(actor, request)).id,
      report.id,
    );
    await activities.startActivity(actor, {
      ...request,
      requestId: randomUUID(),
      confirmTrainee: true,
    });
    attendance = await read();
    assert.equal(
      attendance.find((row) => row.userId === people.volunteer).checkedIn,
      false,
    );
    assert.equal(
      attendance.find((row) => row.userId === people.volunteer)
        .attendanceManual,
      true,
    );
    assert.equal(
      attendance.find((row) => row.userId === people.trainee).checkedIn,
      true,
    );
    assert.equal(
      attendance.find((row) => row.userId === people.volunteer).reports.length,
      2,
    );
    const active = await activities.getMyActiveActivity(actor);
    await activities.endActivity(actor, active.id, {});
    await assert.rejects(
      activities.startActivity(
        { ...actor, roles: [{ roleId: 1, branchId: 'unauthorized' }] },
        { ...request, requestId: randomUUID() },
      ),
    );
    await assert.rejects(
      activities.startActivity(actor, {
        ...request,
        traineeId: people.volunteer,
        requestId: randomUUID(),
      }),
    );
    const past = await make(year - 1);
    await assert.rejects(
      activities.startActivity(actor, {
        ...request,
        recurringActivityId: past,
        requestId: randomUUID(),
      }),
    );
    await recurring.action(admin, first, {
      action: 'unregister',
      userId: people.trainee,
    });
    assert.ok(
      !(await activities.eligibleRecurring(actor)).some(
        (row) => row.id === first,
      ),
    );
    assert.equal((await read()).length, 2);
    assert.equal(
      (await read()).find((row) => row.userId === people.volunteer).reports
        .length,
      2,
    );
    console.log(
      'DEV integration passed: atomic starts, concurrent retries, eligibility, attendance corrections, confirmation, end replay and history',
    );
  } finally {
    // Exact fixture IDs only. No users or pre-existing reports are altered.
    for (const id of fixtures) {
      const events = await db.query(
        'SELECT event_id FROM recurring_activities WHERE id=:id UNION SELECT event_id FROM recurring_sessions WHERE activity_id=:id',
        { replacements: { id }, type: 'SELECT' },
      );
      for (const { event_id: eventId } of events) {
        for (const table of ['volunteer_activity', 'event_pairing', 'attendee'])
          await db.query(
            `DELETE FROM ${table} WHERE ${table === 'volunteer_activity' ? 'event_id' : '"eventId"'}=:eventId`,
            { replacements: { eventId } },
          );
      }
      await db.query('DELETE FROM recurring_sessions WHERE activity_id=:id', {
        replacements: { id },
      });
      await db.query('DELETE FROM recurring_activities WHERE id=:id', {
        replacements: { id },
      });
      for (const { event_id: eventId } of events)
        await db.query('DELETE FROM event WHERE id=:eventId', {
          replacements: { eventId },
        });
    }
    await app.close();
  }
})().catch((error) => {
  console.error('DEV integration failed', error.name);
  process.exitCode = 1;
});
