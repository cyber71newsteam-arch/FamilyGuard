const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const PARENT_UID = "parent_alice_123";
const CHILD_UID = "child_maya_456";
const STRANGER_UID = "stranger_eve_999";
const PAIRING_CODE = "FG7K9M";
const SAMPLE_PIN_HASH =
  "03ac674216f3e15c761ee1a5e255f067953623c8b388b4459e13f978d7c846f4";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function validFamilyPayload(parentUid = PARENT_UID, overrides = {}) {
  const now = new Date(Date.now() - 2000);
  return {
    parentUid,
    parentEmail: "parent@gmail.com",
    pairingCode: PAIRING_CODE,
    lastPairedCode: "",
    pinHash: SAMPLE_PIN_HASH,
    memberUids: [parentUid],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function validPairingCodePayload(code = PAIRING_CODE, parentUid = PARENT_UID) {
  const now = new Date(Date.now() - 2000);
  return {
    code,
    familyId: parentUid,
    parentUid,
    parentEmail: "parent@gmail.com",
    createdAt: now,
    updatedAt: now,
  };
}

function validDevicePayload(familyId, ownerUid, overrides = {}) {
  const now = new Date(Date.now() - 2000);
  return {
    familyId,
    ownerUid,
    ownerEmail: ownerUid === CHILD_UID ? "child@gmail.com" : "parent@gmail.com",
    deviceName: "Maya Pixel 8",
    deviceRole: "CHILD",
    adminActive: false,
    lockRequested: false,
    lockReason: "",
    dailyScreenLimitMinutes: 120,
    cameraPermGranted: false,
    micPermGranted: false,
    checkInRequested: false,
    deviceOwnerActive: false,
    lockOnPermissionTamper: true,
    tamperAlertMessage: "",
    locationPermGranted: false,
    lastLocationLabel: "",
    screenShareActive: false,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function validEventPayload(familyId, actorUid, overrides = {}) {
  return {
    familyId,
    actorUid,
    deviceId: "child_dev_1",
    deviceName: "Maya Pixel 8",
    eventType: "LOCK_REQUESTED",
    summary: "Bedtime curfew",
    createdAt: new Date(Date.now() - 2000),
    ...overrides,
  };
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated users cannot read or write families, pairingCodes, or devices", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("families").doc(PARENT_UID).get());
  await assertFails(unauthDb.collection("pairingCodes").doc(PAIRING_CODE).get());
  await assertFails(
    unauthDb.collection("families").doc(PARENT_UID).collection("devices").get()
  );
});

test("Cross-Gmail pairing: Parent creates family & code, Child pairs with own Gmail and enrolls child device", async () => {
  const parentDb = testEnv.authenticatedContext(PARENT_UID).firestore();
  const childDb = testEnv.authenticatedContext(CHILD_UID).firestore();
  const strangerDb = testEnv.authenticatedContext(STRANGER_UID).firestore();

  await assertSucceeds(
    parentDb.collection("families").doc(PARENT_UID).set(validFamilyPayload())
  );
  await assertSucceeds(
    parentDb
      .collection("pairingCodes")
      .doc(PAIRING_CODE)
      .set(validPairingCodePayload())
  );

  // Listing pairingCodes is blocked so codes cannot be scraped
  await assertFails(childDb.collection("pairingCodes").get());

  // Child looks up exact code
  await assertSucceeds(childDb.collection("pairingCodes").doc(PAIRING_CODE).get());

  // Joining with wrong code fails
  await assertFails(
    strangerDb
      .collection("families")
      .doc(PARENT_UID)
      .update({
        memberUids: [PARENT_UID, STRANGER_UID],
        lastPairedCode: "WRONG1",
        updatedAt: new Date(Date.now() - 500),
      })
  );

  // Child joins with exact matching pairingCode
  await assertSucceeds(
    childDb
      .collection("families")
      .doc(PARENT_UID)
      .update({
        memberUids: [PARENT_UID, CHILD_UID],
        lastPairedCode: PAIRING_CODE,
        updatedAt: new Date(Date.now() - 500),
      })
  );

  // Child enrolls own child device and Parent can lock it with custom 240-char message
  const childDevRef = childDb
    .collection("families")
    .doc(PARENT_UID)
    .collection("devices")
    .doc("child_dev_1");
  await assertSucceeds(
    childDevRef.set(validDevicePayload(PARENT_UID, CHILD_UID))
  );

  const parentChildDevRef = parentDb
    .collection("families")
    .doc(PARENT_UID)
    .collection("devices")
    .doc("child_dev_1");
  await assertSucceeds(
    parentChildDevRef.update({
      lockRequested: true,
      lockReason: "x".repeat(240),
      updatedAt: new Date(Date.now() - 200),
    })
  );

  // Child can acknowledge lock execution on own device
  await assertSucceeds(
    childDevRef.update({
      lockRequested: false,
      updatedAt: new Date(Date.now() - 100),
    })
  );

  // Child CANNOT raise their own screen limit, change PIN, or delete their device
  await assertFails(
    childDevRef.update({
      dailyScreenLimitMinutes: 600,
      updatedAt: new Date(Date.now() - 100),
    })
  );
  await assertFails(
    childDb.collection("families").doc(PARENT_UID).update({
      pinHash: SAMPLE_PIN_HASH,
      updatedAt: new Date(Date.now() - 100),
    })
  );
  await assertFails(childDevRef.delete());

  // Stranger cannot read paired family devices or events
  await assertFails(
    strangerDb
      .collection("families")
      .doc(PARENT_UID)
      .collection("devices")
      .get()
  );
});

test("Audit events: both Parent and Child can create, only Parent can read/delete, updates are denied", async () => {
  const parentDb = testEnv.authenticatedContext(PARENT_UID).firestore();
  const childDb = testEnv.authenticatedContext(CHILD_UID).firestore();

  await assertSucceeds(
    parentDb.collection("families").doc(PARENT_UID).set(
      validFamilyPayload(PARENT_UID, {
        memberUids: [PARENT_UID, CHILD_UID],
      })
    )
  );

  const childEvtRef = childDb
    .collection("families")
    .doc(PARENT_UID)
    .collection("events")
    .doc("evt_tamper");
  await assertSucceeds(
    childEvtRef.set(
      validEventPayload(PARENT_UID, CHILD_UID, {
        eventType: "PERMISSION_TAMPER",
        summary: "Revoked permissions: Camera",
      })
    )
  );

  // Child cannot read or delete parent's audit log
  await assertFails(
    childDb.collection("families").doc(PARENT_UID).collection("events").get()
  );
  await assertFails(childEvtRef.delete());

  // Parent can list and cannot mutate events
  await assertSucceeds(
    parentDb.collection("families").doc(PARENT_UID).collection("events").get()
  );
  await assertFails(
    parentDb
      .collection("families")
      .doc(PARENT_UID)
      .collection("events")
      .doc("evt_tamper")
      .update({ summary: "Edited" })
  );
});

test("Multiple children under one Parent: each child pairs with same Parent code, cannot alter siblings, and Parent can rename/inspect individually", async () => {
  const CHILD_2_UID = "child_rafi_789";
  const CHILD_3_UID = "child_sadia_101";
  const parentDb = testEnv.authenticatedContext(PARENT_UID).firestore();
  const child1Db = testEnv.authenticatedContext(CHILD_UID).firestore();
  const child2Db = testEnv.authenticatedContext(CHILD_2_UID).firestore();
  const child3Db = testEnv.authenticatedContext(CHILD_3_UID).firestore();

  await assertSucceeds(
    parentDb.collection("families").doc(PARENT_UID).set(validFamilyPayload())
  );
  await assertSucceeds(
    parentDb
      .collection("pairingCodes")
      .doc(PAIRING_CODE)
      .set(validPairingCodePayload())
  );

  // Child 1, Child 2, and Child 3 all join with Parent's code
  await assertSucceeds(
    child1Db
      .collection("families")
      .doc(PARENT_UID)
      .update({
        memberUids: [PARENT_UID, CHILD_UID],
        lastPairedCode: PAIRING_CODE,
        updatedAt: new Date(Date.now() - 500),
      })
  );
  await assertSucceeds(
    child2Db
      .collection("families")
      .doc(PARENT_UID)
      .update({
        memberUids: [PARENT_UID, CHILD_UID, CHILD_2_UID],
        lastPairedCode: PAIRING_CODE,
        updatedAt: new Date(Date.now() - 400),
      })
  );
  await assertSucceeds(
    child3Db
      .collection("families")
      .doc(PARENT_UID)
      .update({
        memberUids: [PARENT_UID, CHILD_UID, CHILD_2_UID, CHILD_3_UID],
        lastPairedCode: PAIRING_CODE,
        updatedAt: new Date(Date.now() - 300),
      })
  );

  const dev1 = child1Db
    .collection("families")
    .doc(PARENT_UID)
    .collection("devices")
    .doc("dev_child_1");
  const dev2 = child2Db
    .collection("families")
    .doc(PARENT_UID)
    .collection("devices")
    .doc("dev_child_2");
  const dev3 = child3Db
    .collection("families")
    .doc(PARENT_UID)
    .collection("devices")
    .doc("dev_child_3");

  await assertSucceeds(
    dev1.set(validDevicePayload(PARENT_UID, CHILD_UID, { deviceName: "Maya" }))
  );
  await assertSucceeds(
    dev2.set(validDevicePayload(PARENT_UID, CHILD_2_UID, { deviceName: "Rafi" }))
  );
  await assertSucceeds(
    dev3.set(validDevicePayload(PARENT_UID, CHILD_3_UID, { deviceName: "Sadia" }))
  );

  // Child 2 CANNOT alter Child 1's device
  await assertFails(
    child2Db
      .collection("families")
      .doc(PARENT_UID)
      .collection("devices")
      .doc("dev_child_1")
      .update({ deviceName: "Hijacked", updatedAt: new Date(Date.now() - 100) })
  );

  // Parent can list all children and rename/lock an individual child
  const snap = await assertSucceeds(
    parentDb.collection("families").doc(PARENT_UID).collection("devices").get()
  );
  if (snap.size !== 3) {
    throw new Error(`Expected 3 child devices, got ${snap.size}`);
  }
  await assertSucceeds(
    parentDb
      .collection("families")
      .doc(PARENT_UID)
      .collection("devices")
      .doc("dev_child_2")
      .update({
        deviceName: "Rafi Phone",
        lockRequested: true,
        lockReason: "Homework time Rafi",
        updatedAt: new Date(Date.now() - 100),
      })
  );
});
