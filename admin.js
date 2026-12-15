import {
    collection,
    addDoc,
    getDocs,
    deleteDoc,
    doc,
    getDoc,
    updateDoc,
    writeBatch
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

import {
    signInWithEmailAndPassword,
    signOut,
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { auth, db } from "./js/firebase.js";
import { escapeHtml, safeExternalUrl, safeAssetFilename, safeGalleryPath, safeDocumentId } from "./js/safe-content.js";
import { withProjectPresentation } from "./js/fallback-content.js";

const projectPreviewExtensions = new Set(["jpg", "jpeg", "png", "webp", "gif", "mp4", "webm", "ogg", "ogv", "pdf"]);
const projectResultExtensions = new Set(["jpg", "jpeg", "png", "webp", "gif", "mp4", "webm", "ogg", "ogv"]);

/* =========================
   🔹 EDITING STATE
========================= */
let editingProjectId = null;
let editingSkillId = null;
let editingCertificateId = null;
let editingAchievementId = null;
let editingResearchId = null;
let skillCategories = [];

const defaultSkillCategories = [
    "Programming",
    "AI & Machine Learning",
    "Databases & Cloud"
];

function normalizeSkillCategoryName(value) {
    const name = String(value ?? "").trim();
    return name === "Computer Science Foundations" ? "Databases & Cloud" : name;
}

function skillCategoryIdForName(name, existingIds = new Set()) {
    const base = String(name ?? "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "skill-type";
    let id = base;
    let suffix = 2;
    while (existingIds.has(id)) id = `${base}-${suffix++}`;
    return id;
}

function sortSkillCategories(categories) {
    return [...categories].sort((left, right) =>
        (left.order ?? Number.MAX_SAFE_INTEGER) - (right.order ?? Number.MAX_SAFE_INTEGER) ||
        left.name.localeCompare(right.name)
    );
}

function sortByDisplayOrder(documents) {
    return [...documents].filter(item => safeDocumentId(item.id)).sort((a, b) => {
        const orderA = a.data().order ?? Number.MAX_SAFE_INTEGER;
        const orderB = b.data().order ?? Number.MAX_SAFE_INTEGER;
        return orderA - orderB || a.id.localeCompare(b.id);
    });
}

async function nextDisplayOrder(collectionName) {
    const snapshot = await getDocs(collection(db, collectionName));
    return Math.max(-1, ...snapshot.docs.map(item => Number(item.data().order)).filter(Number.isFinite)) + 1;
}

async function missingAsset(paths) {
    for (const path of [...new Set(paths.filter(Boolean))]) {
        try {
            const response = await fetch(encodeURI(path), { cache: "no-store" });
            if (!response.ok || /text\/html/i.test(response.headers.get("content-type") || "")) return path;
        } catch { return path; }
    }
    return "";
}

window.moveContentItem = async function(collectionName, id, direction) {
    const allowedCollections = ["projects", "certificates", "achievements", "research"];
    id = safeDocumentId(id);
    if (!id || !allowedCollections.includes(collectionName) || ![-1, 1].includes(direction)) return;
    const snapshot = await getDocs(collection(db, collectionName));
    const documents = sortByDisplayOrder(snapshot.docs);
    const currentIndex = documents.findIndex(item => item.id === id);
    const destinationIndex = currentIndex + direction;

    if (currentIndex < 0 || destinationIndex < 0 || destinationIndex >= documents.length) return;

    [documents[currentIndex], documents[destinationIndex]] =
        [documents[destinationIndex], documents[currentIndex]];

    const batch = writeBatch(db);
    documents.forEach((item, index) => {
        batch.update(item.ref, { order: index });
    });
    await batch.commit();

    const loaders = {
        projects: loadProjects,
        certificates: loadCertificates,
        achievements: loadAchievements,
        research: loadResearch
    };
    loaders[collectionName]?.();
};

function reorderButtons(collectionName, id) {
    id = safeDocumentId(id);
    if (!id) return "";
    return `
        <button class="order-btn" title="Move up" onclick="moveContentItem('${collectionName}', '${id}', -1)">↑</button>
        <button class="order-btn" title="Move down" onclick="moveContentItem('${collectionName}', '${id}', 1)">↓</button>
    `;
}


document.addEventListener("DOMContentLoaded", () => {

    const loginSection = document.getElementById("loginSection");
    const adminPanel = document.getElementById("adminPanel");

    function showAdminSection(sectionName) {
        document.querySelectorAll("[data-admin-section]").forEach(section => {
            section.classList.toggle("is-active", section.dataset.adminSection === sectionName);
        });
        document.querySelectorAll("[data-admin-target]").forEach(button => {
            button.classList.toggle("is-active", button.dataset.adminTarget === sectionName);
        });
    }

    document.querySelectorAll("[data-admin-target]").forEach(button => {
        button.addEventListener("click", () => showAdminSection(button.dataset.adminTarget));
    });

    showAdminSection("projects");

    // 🔐 LOGIN
    loginSection.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!loginSection.reportValidity()) return;
        const email = document.getElementById("adminEmail").value.trim();
        const password = document.getElementById("adminPassword").value.trim();
        const status = document.getElementById("adminStatus");
        const submitButton = document.getElementById("loginBtn");
        status.textContent = "Signing in…";
        submitButton.disabled = true;

        try {
            await signInWithEmailAndPassword(auth, email, password);
        } catch (error) {
            console.error("Administrator sign-in failed.", error);
            status.textContent = "Sign-in failed. Check your credentials and try again.";
        } finally {
            submitButton.disabled = false;
        }
    });

    // 🔓 LOGOUT
    document.getElementById("logoutBtn").addEventListener("click", async () => {
        await signOut(auth);
    });

    // 👀 AUTH STATE
    onAuthStateChanged(auth, (user) => {
    const loginTitle = document.getElementById("adminLoginTitle");

    if (user) {
        loginSection.style.display = "none";
        adminPanel.style.display = "block";
        if (loginTitle) loginTitle.style.display = "none";

        [loadMessages, loadProjects, loadCertificates, loadSkills, loadAchievements, loadResearch, loadGalleryEvents].forEach(load => {
            load().catch(error => {
                console.error("Could not load admin content.", error);
                const status = document.getElementById("adminContentStatus");
                if (status) status.textContent = "Some admin content could not be loaded. Check your connection and access, then refresh.";
            });
        });
    } else {
        loginSection.style.display = "block";
        adminPanel.style.display = "none";
        if (loginTitle) loginTitle.style.display = "block";
    }
});


    function setupEmojiPicker(pickerId, inputId) {
        const picker = document.getElementById(pickerId);
        const input = document.getElementById(inputId);

        if (!picker || !input) return; // safety

        picker.querySelectorAll("span").forEach(span => {
            span.addEventListener("click", () => {

                // remove previous selection
                picker.querySelectorAll("span").forEach(s => s.classList.remove("active"));

                // set new
                span.classList.add("active");
                input.value = span.dataset.icon;
            });
        });
    }

    // initialize
    setupEmojiPicker("achievementIconPicker", "achievementIcon");
    setupEmojiPicker("researchIconPicker", "researchIcon");


});

    // ➕ ADD PROJECT
document.getElementById("addProjectBtn").addEventListener("click", async () => {

    const title = document.getElementById("projectTitle").value.trim();
    const year = document.getElementById("projectYear").value.trim();
    const shortDesc = document.getElementById("shortDesc").value.trim();
    const category = document.getElementById("projectCategory").value;
    const description = document.getElementById("projectFullDesc").value.trim();
    const techStack = document.getElementById("projectTechStack").value.trim();
    const dataset = document.getElementById("projectDataset").value.trim();
    const githubInput = document.getElementById("projectGithub").value.trim();
    const liveWebsiteInput = document.getElementById("projectLiveWebsite").value.trim();
    const paperInput = document.getElementById("projectPaper").value.trim();
    const github = githubInput ? safeExternalUrl(githubInput) : "";
    const paper = paperInput ? safeExternalUrl(paperInput) : "";
    const liveWebsite = liveWebsiteInput ? safeExternalUrl(liveWebsiteInput) : "";
    const resultInputs = [
        document.getElementById("projectResult1").value.trim(),
        document.getElementById("projectResult2").value.trim()
    ];
    const screenshots = resultInputs.map(input => input ? safeAssetFilename(input) : "");
    const fileInput = document.getElementById("projectFileName").value.trim();
    const fileName = fileInput ? safeAssetFilename(fileInput) : "";

    if (!title || !description || !category) {
        alert("Title, description, and a project category are required.");
        return;
    }
    if (year && !/^(19|20)\d{2}$/.test(year)) {
        alert("Enter a four-digit project year.");
        return;
    }
    if ((githubInput && !github) || (liveWebsiteInput && !liveWebsite) || (paperInput && !paper)) {
        alert("Use HTTP(S) links for project URLs.");
        return;
    }
    if (fileInput && (!fileName || fileInput !== fileName || !projectPreviewExtensions.has(fileName.split(".").pop().toLowerCase()))) {
        alert("Preview must be an image, PDF, or MP4, WebM, or OGG file from the project assets folder.");
        return;
    }

    const invalidResult = screenshots.some((filename, index) => {
        if (!resultInputs[index]) return false;
        const extension = filename.split(".").pop().toLowerCase();
        return !filename || filename !== resultInputs[index] || !projectResultExtensions.has(extension);
    });
    if (invalidResult) {
        alert("Each result must be an image or MP4, WebM, or OGG video filename from the project assets folder.");
        return;
    }

    const missingProjectFile = await missingAsset([fileName, ...screenshots].filter(Boolean).map(name => `assets/projects/${name}`));
    if (missingProjectFile) {
        alert(`File not found: ${missingProjectFile}. Publish it in assets/projects first and check the spelling.`);
        return;
    }

    try {

        // 🔁 UPDATE MODE
        if (editingProjectId) {

            await updateDoc(doc(db, "projects", editingProjectId), {
                title,
                titleManual: true,
                year: year || null,
                shortDesc,
                category: category || null,
                description,
                techStack: techStack || null,
                techStackManual: true,
                dataset: dataset || null,
                github: github || null,
                liveWebsite: liveWebsite || null,
                paper: paper || null,
                screenshots,
                fileName: fileName || null,
                updatedAt: new Date()
            });

            editingProjectId = null;
            document.getElementById("addProjectBtn").textContent = "Add Project";
            loadProjects();
            alert("Project Updated");
            return;
        }

        // ➕ ADD MODE (THIS WAS MISSING)
        await addDoc(collection(db, "projects"), {
            title,
            titleManual: true,
            year: year || null,
            shortDesc,
            category: category || null,
            description,
            techStack: techStack || null,
            techStackManual: true,
            dataset: dataset || null,
            github: github || null,
            liveWebsite: liveWebsite || null,
            paper: paper || null,
            screenshots,
            fileName: fileName || null,
            order: await nextDisplayOrder("projects"),
            createdAt: new Date()
        });

        alert("Project Added Successfully");

        // Clear form
        document.getElementById("projectTitle").value = "";
        document.getElementById("projectYear").value = "";
        document.getElementById("shortDesc").value = "";
        document.getElementById("projectCategory").value = "";
        document.getElementById("projectFullDesc").value = "";
        document.getElementById("projectTechStack").value = "";
        document.getElementById("projectDataset").value = "";
        document.getElementById("projectGithub").value = "";
        document.getElementById("projectLiveWebsite").value = "";
        document.getElementById("projectPaper").value = "";
        document.getElementById("projectResult1").value = "";
        document.getElementById("projectResult2").value = "";
        document.getElementById("projectFileName").value = "";

        loadProjects();

    } catch (error) {
        console.error(error);
        alert("Error adding project");
    }

});
// ➕ ADD CERTIFICATE
document.getElementById("addCertBtn").addEventListener("click", async () => {

    const title = document.getElementById("certTitle").value.trim();
    const issuer = document.getElementById("certIssuer").value.trim();
    const fileInput = document.getElementById("certFileName").value.trim();
    const fileName = safeAssetFilename(fileInput);

    if (!title || !issuer || !fileName || fileInput !== fileName || !/\.(pdf|png|jpe?g|webp)$/i.test(fileName)) {
        alert("Enter a title, issuer, and exact PDF, PNG, JPG, or WebP file name (without a folder path).");
        return;
    }

    try {
        const response = await fetch(`assets/certificates/${encodeURIComponent(fileName)}`, { method: "GET", cache: "no-store" });
        if (!response.ok || /text\/html/i.test(response.headers.get("content-type") || "")) throw new Error("File not found");
    } catch (error) {
        alert("Could not find this certificate file. Add it to assets/certificates and publish it first, then check the spelling and try again.");
        return;
    }

    try {
    // 🔁 UPDATE MODE
    if (editingCertificateId) {

        await updateDoc(doc(db, "certificates", editingCertificateId), {
            title,
            issuer,
            fileName,
            updatedAt: new Date()
        });

        editingCertificateId = null;
        document.getElementById("addCertBtn").textContent = "Add Certificate";

        loadCertificates();
        alert("Certificate Updated");
        return;
    }

    // ➕ ADD MODE
    await addDoc(collection(db, "certificates"), {
        title,
        issuer,
        fileName,
        order: await nextDisplayOrder("certificates"),
        createdAt: new Date()
    });

    alert("Certificate Added");

    document.getElementById("certTitle").value = "";
    document.getElementById("certIssuer").value = "";
    document.getElementById("certFileName").value = "";

    loadCertificates();
    } catch (error) {
        console.error("Could not save certificate.", error);
        alert("Could not save the certificate. Check your connection and access, then try again.");
    }
});

    // ➕ ADD SKILL (NEW STRUCTURE)
    document.getElementById("addSkillBtn").addEventListener("click", async () => {
        const name = document.getElementById("skillName").value.trim();
        const iconUrlValue = document.getElementById("skillIconUrl").value.trim();
        const iconUrl = safeExternalUrl(iconUrlValue);
        const brandColorValue = document.getElementById("skillBrandColor").value.trim();
        const context = document.getElementById("skillContext").value.trim();
        const brandColor = /^#[\da-f]{6}$/i.test(brandColorValue) ? brandColorValue : "";
        const categoryId = document.getElementById("skillCategory").value;
        const category = skillCategories.find(item => item.id === categoryId);

        if (!name || !category) {
            alert("Enter a skill name and choose a skill type.");
            return;
        }
        if (iconUrlValue && !iconUrl.startsWith("https:")) {
            alert("Use a secure HTTPS address for the brand icon.");
            return;
        }
        if (brandColorValue && !brandColor) {
            alert("Enter a valid six-digit hex color, such as #3776AB.");
            return;
        }

        const skillFields = {
            name,
            iconUrl: iconUrl || null,
            brandColor: brandColor || null,
            context: context || null,
            category: category.name,
            categoryId: category.id,
            updatedAt: new Date()
        };

        try {
        const wasEditing = Boolean(editingSkillId);
        if (wasEditing) {
            await updateDoc(doc(db, "skills", editingSkillId), skillFields);
            editingSkillId = null;
            document.getElementById("addSkillBtn").textContent = "Add Skill";
        } else {
            await addDoc(collection(db, "skills"), {
                ...skillFields,
                order: await nextDisplayOrder("skills"),
                createdAt: new Date()
            });
        }

        alert(wasEditing ? "Skill Updated" : "Skill Saved");
        document.getElementById("skillName").value = "";
        document.getElementById("skillIconUrl").value = "";
        document.getElementById("skillBrandColor").value = "";
        document.getElementById("skillContext").value = "";
        document.getElementById("skillCategory").value = "";
        loadSkills();
        } catch (error) {
            console.error("Could not save skill.", error);
            alert("Could not save the skill. Check your connection and access, then try again.");
        }
    });

    document.getElementById("addSkillCategoryBtn").addEventListener("click", async () => {
        const input = document.getElementById("newSkillCategoryName");
        const status = document.getElementById("skillCategoryStatus");
        const name = normalizeSkillCategoryName(input.value);
        if (!name) {
            status.textContent = "Enter a name for the new skill type.";
            input.focus();
            return;
        }
        if (skillCategories.some(category => category.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
            status.textContent = "That skill type already exists.";
            return;
        }

        try {
            const order = Math.max(-1, ...skillCategories.map(category => Number(category.order)).filter(Number.isFinite)) + 1;
            await addDoc(collection(db, "skillCategories"), {
                name,
                order,
                createdAt: new Date()
            });
            input.value = "";
            status.textContent = `“${name}” is now available for skills and will appear in the public toolkit.`;
            await loadSkills();
        } catch (error) {
            console.error("Could not add skill type.", error);
            status.textContent = "Could not save this skill type. Check your Firebase access and try again.";
        }
    });


// ➕ ADD ACHIEVEMENT
document.getElementById("addAchievementBtn").addEventListener("click", async () => {

    const icon = document.getElementById("achievementIcon").value.trim();
    const title = document.getElementById("achievementTitle").value.trim();
    const subtitle = document.getElementById("achievementSubtitle").value.trim();
    const description = document.getElementById("achievementDesc").value.trim();
    const year = document.getElementById("achievementYear").value.trim();

    if (!title) {
        alert("Enter title");
        return;
    }

    try {

        // 🔁 UPDATE MODE
        if (editingAchievementId) {

            await updateDoc(doc(db, "achievements", editingAchievementId), {
                icon: icon || null,
                title,
                subtitle: subtitle || null,
                description: description || null,
                year: year || null,
                updatedAt: new Date()
            });

            editingAchievementId = null;
            document.getElementById("addAchievementBtn").textContent = "Add Achievement";
            loadAchievements();
            alert("Achievement Updated");
            return;
        }

        // ➕ ADD MODE
        await addDoc(collection(db, "achievements"), {
            icon: icon || null,
            title,
            subtitle: subtitle || null,
            description: description || null,
            year: year || null,
            order: await nextDisplayOrder("achievements"),
            createdAt: new Date()
        });

        alert("Achievement Added");

        // 🧹 Clear fields
        document.getElementById("achievementIcon").value = "";
        document.getElementById("achievementTitle").value = "";
        document.getElementById("achievementSubtitle").value = "";
        document.getElementById("achievementDesc").value = "";
        document.getElementById("achievementYear").value = "";

        loadAchievements();

    } catch (error) {
        console.error(error);
        alert("Error adding achievement");
    }
});

// ➕ ADD RESEARCH
document.getElementById("addResearchBtn").addEventListener("click", async () => {

    const icon = (document.getElementById("researchIcon").value || "").trim();
    const title = document.getElementById("researchTitle").value.trim();
    const subtitle = document.getElementById("researchSubtitle").value.trim();
    const description = document.getElementById("researchDesc").value.trim();
    const paperInput = document.getElementById("researchPaper").value.trim();
    const githubInput = document.getElementById("researchGithub").value.trim();
    const paper = paperInput ? safeExternalUrl(paperInput) : "";
    const github = githubInput ? safeExternalUrl(githubInput) : "";

    if (!title) {
        alert("Enter title");
        return;
    }
    if ((paperInput && !paper) || (githubInput && !github)) {
        alert("Research links must use HTTP or HTTPS.");
        return;
    }

    try {

        const researchData = {
            icon: icon || "🔬",   // ✅ fallback icon (important)
            title,
            subtitle: subtitle || "",
            description: description || "",
            paper: paper || "",
            github: github || "",
            updatedAt: new Date()
        };

        // 🔁 UPDATE MODE
        if (editingResearchId) {

            await updateDoc(doc(db, "research", editingResearchId), researchData);

            editingResearchId = null;
            document.getElementById("addResearchBtn").textContent = "Add Research";

            loadResearch();
            alert("Research Updated");
            return;
        }

        // ➕ ADD MODE
        await addDoc(collection(db, "research"), {
            ...researchData,
            order: await nextDisplayOrder("research"),
            createdAt: new Date()
        });

        alert("Research Added");

        // 🧹 Clear fields
        document.getElementById("researchIcon").value = "";
        document.getElementById("researchTitle").value = "";
        document.getElementById("researchSubtitle").value = "";
        document.getElementById("researchDesc").value = "";
        document.getElementById("researchPaper").value = "";
        document.getElementById("researchGithub").value = "";

        // 🧹 REMOVE ACTIVE EMOJI SELECTION (IMPORTANT)
        document.querySelectorAll("#researchIconPicker span")
            .forEach(s => s.classList.remove("active"));

        loadResearch();

    } catch (error) {
        console.error("Research Error:", error);
        alert("Error adding/updating research");
    }
});





// 📩 LOAD MESSAGES
async function loadMessages() {
    const container = document.getElementById("messagesContainer");
    if (!container) return;

    container.innerHTML = "";

    const querySnapshot = await getDocs(collection(db, "messages"));

    const toDate = value => {
        if (value?.toDate) return value.toDate();
        if (value instanceof Date) return value;
        if (Number.isFinite(value?.seconds)) return new Date(value.seconds * 1000);
        return null;
    };
    const messages = querySnapshot.docs
        .map(docSnap => ({ id: docSnap.id, data: docSnap.data() }))
        .sort((left, right) => (toDate(right.data.createdAt)?.getTime() || 0) - (toDate(left.data.createdAt)?.getTime() || 0));

    if (!messages.length) container.textContent = "No messages yet.";
    messages.forEach(({ id, data }) => {
        id = safeDocumentId(id);
        if (!id) return;
        const sentAt = toDate(data.createdAt);
        const hasSentAt = sentAt && !Number.isNaN(sentAt.getTime());
        const sentLabel = hasSentAt
            ? `Sent ${sentAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
            : "Date unavailable";

        container.innerHTML += `
            <div class="message-card">
                <button class="message-delete" onclick="deleteMessage('${id}')">
                    Delete
                </button>

                <div class="message-name">
                    ${escapeHtml(data.name || "No Name")}
                </div>

                <div class="message-email">
                    ${escapeHtml(data.email || "No Email")}
                </div>

                <time class="message-date"${hasSentAt ? ` datetime="${escapeHtml(sentAt.toISOString())}"` : ""}>${escapeHtml(sentLabel)}</time>

                <div class="message-text">
                    ${escapeHtml(data.message || "")}
                </div>
            </div>
        `;
    });
}

// 📦 LOAD PROJECTS (Admin View)
async function loadProjects() {
    const querySnapshot = await getDocs(collection(db, "projects"));
    const container = document.getElementById("adminProjectsContainer");
    if (!container) return;

    container.innerHTML = "";

    sortByDisplayOrder(querySnapshot.docs).forEach((docSnap) => {
        const data = docSnap.data();
        const id = docSnap.id;
        const project = withProjectPresentation(data, id);

        container.innerHTML += `
            <div class="project-admin-card">
                <div class="project-admin-content">
                    <div class="project-admin-title">
                        ${escapeHtml(data.title)}
                    </div>
                    <div class="project-admin-file">
                        ${escapeHtml(data.fileName || "No file attached")}
                    </div>
                    <div class="project-admin-file">
                        Category: ${escapeHtml(data.category || "Category not set")}
                    </div>
                    ${project.year ? `<div class="project-admin-file">Year: ${escapeHtml(project.year)}</div>` : ""}
                    ${safeExternalUrl(data.liveWebsite || data.website)
                        ? `<a class="project-admin-website" href="${escapeHtml(safeExternalUrl(data.liveWebsite || data.website))}" target="_blank" rel="noopener noreferrer">View live site ↗</a>`
                        : `<div class="project-admin-file">No live website set</div>`}
                </div>

                <div class="project-admin-actions">
                    ${reorderButtons("projects", id)}
                    <button class="edit-btn" onclick="editProject('${id}')">Edit</button>
                    <button class="delete-btn" onclick="deleteProject('${id}')">Delete</button>
                </div>
            </div>
        `;
    });
}


// 📜 LOAD CERTIFICATES (Admin View - Compact Grid)
async function loadCertificates() {
    const querySnapshot = await getDocs(collection(db, "certificates"));
    const container = document.getElementById("adminCertificatesContainer");
    if (!container) return;

    container.innerHTML = "";

    sortByDisplayOrder(querySnapshot.docs).forEach((docSnap) => {
        const data = docSnap.data();
        const id = docSnap.id;

        container.innerHTML += `
            <div class="certificate-admin-card">
                <div class="certificate-admin-content">
                    <div class="certificate-admin-title">
                        ${escapeHtml(data.title)}
                    </div>
                    <div class="certificate-admin-issuer">
                        ${escapeHtml(data.issuer || "No issuer")}
                    </div>
                </div>

                <div class="certificate-admin-actions">
                    ${reorderButtons("certificates", id)}
                    <button class="edit-btn" onclick="editCertificate('${id}')">Edit</button>
                    <button class="delete-btn" onclick="deleteCertificate('${id}')">Delete</button>
                </div>
            </div>
        `;
    });
}


async function loadSkillCategories() {
    const categorySnapshot = await getDocs(collection(db, "skillCategories"));
    let categories = categorySnapshot.docs.map(item => ({ id: item.id, ...item.data() }))
        .filter(item => safeDocumentId(item.id) && String(item.name || "").trim());
    const skillSnapshot = await getDocs(collection(db, "skills"));

    const knownNames = new Set(categories.map(item => normalizeSkillCategoryName(item.name).toLocaleLowerCase()));
    const discoveredNames = categories.length ? [] : [...defaultSkillCategories];
    skillSnapshot.docs.forEach(item => {
        const name = normalizeSkillCategoryName(item.data().category || "Uncategorized");
        if (name && !knownNames.has(name.toLocaleLowerCase()) && !discoveredNames.some(value => value.toLocaleLowerCase() === name.toLocaleLowerCase())) {
            discoveredNames.push(name);
        }
    });

    if (discoveredNames.length) {
        const existingIds = new Set(categories.map(item => item.id));
        const nextOrder = Math.max(-1, ...categories.map(item => Number(item.order)).filter(Number.isFinite)) + 1;
        const batch = writeBatch(db);
        discoveredNames.forEach((name, index) => {
            const id = skillCategoryIdForName(name, existingIds);
            existingIds.add(id);
            batch.set(doc(collection(db, "skillCategories"), id), {
                name,
                order: nextOrder + index,
                createdAt: new Date()
            });
        });
        await batch.commit();
        const refreshed = await getDocs(collection(db, "skillCategories"));
        categories = refreshed.docs.map(item => ({ id: item.id, ...item.data() }))
            .filter(item => safeDocumentId(item.id) && String(item.name || "").trim());
    }

    skillCategories = sortSkillCategories(categories);

    const select = document.getElementById("skillCategory");
    if (select) {
        const selectedId = select.value;
        select.innerHTML = `<option value="">Choose a skill type</option>${skillCategories.map(category => `
            <option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>
        `).join("")}`;
        if (skillCategories.some(category => category.id === selectedId)) select.value = selectedId;
    }

    const manager = document.getElementById("adminSkillCategoriesContainer");
    if (manager) {
        manager.innerHTML = skillCategories.map(category => `
            <div class="skill-category-row">
                <label for="skill-category-name-${escapeHtml(category.id)}">Skill type</label>
                <input id="skill-category-name-${escapeHtml(category.id)}" type="text" maxlength="60" value="${escapeHtml(category.name)}" aria-label="Skill type name">
                <button class="edit-btn" type="button" onclick="saveSkillCategory('${escapeHtml(category.id)}')">Save name</button>
            </div>
        `).join("");
    }
    return skillCategories;
}

window.saveSkillCategory = async function(id) {
    id = safeDocumentId(id);
    const current = skillCategories.find(category => category.id === id);
    const input = document.getElementById(`skill-category-name-${id}`);
    const status = document.getElementById("skillCategoryStatus");
    if (!current || !input || !status) return;

    const name = normalizeSkillCategoryName(input.value);
    if (!name) {
        status.textContent = "A skill type name cannot be empty.";
        input.focus();
        return;
    }
    if (skillCategories.some(category => category.id !== id && category.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        status.textContent = "That skill type name is already in use.";
        input.focus();
        return;
    }
    if (name === current.name) {
        status.textContent = "This skill type name is already up to date.";
        return;
    }

    try {
        const skills = await getDocs(collection(db, "skills"));
        const oldName = normalizeSkillCategoryName(current.name).toLocaleLowerCase();
        const assignedSkills = skills.docs.filter(item => {
            const data = item.data();
            return data.categoryId === id || normalizeSkillCategoryName(data.category || "").toLocaleLowerCase() === oldName;
        });

        for (let start = 0; start < assignedSkills.length; start += 450) {
            const batch = writeBatch(db);
            assignedSkills.slice(start, start + 450).forEach(item => {
                batch.update(item.ref, { category: name, categoryId: id, updatedAt: new Date() });
            });
            await batch.commit();
        }
        await updateDoc(doc(db, "skillCategories", id), { name, updatedAt: new Date() });
        status.textContent = `Skill type renamed to “${name}”.`;
        await loadSkills();
    } catch (error) {
        console.error("Could not rename skill type.", error);
        status.textContent = "Could not rename this skill type. Check your Firebase access and try again.";
    }
};

// 📚 LOAD SKILLS BY THEIR MANAGED TYPES
async function loadSkills() {
    const container = document.getElementById("adminSkillsContainer");
    if (!container) return;

    try {
        await loadSkillCategories();
        const querySnapshot = await getDocs(collection(db, "skills"));
        const records = sortByDisplayOrder(querySnapshot.docs).map(item => ({ id: item.id, data: item.data() }));
        const categoryFor = data => {
            const legacyName = normalizeSkillCategoryName(data.category || "Uncategorized");
            return skillCategories.find(category => category.id === data.categoryId) ||
                skillCategories.find(category => category.name.toLocaleLowerCase() === legacyName.toLocaleLowerCase());
        };

        container.innerHTML = skillCategories.map(category => {
            const items = records.filter(record => categoryFor(record.data)?.id === category.id);
            return `
                <section class="skill-admin-group">
                    <h4>${escapeHtml(category.name)} <small>${items.length} ${items.length === 1 ? "skill" : "skills"}</small></h4>
                    <div class="skill-admin-group-items">${items.length ? items.map(({ id, data }) => `
                        <div class="skill-admin-card">
                            <span class="skill-admin-mark" aria-hidden="true" style="--skill-admin-color:${/^#[\da-f]{6}$/i.test(String(data.brandColor || "")) ? data.brandColor : "#B4432A"}">${escapeHtml(String(data.name || "Tool").trim().slice(0, 2).toUpperCase())}</span>
                            <span class="skill-admin-details"><strong>${escapeHtml(data.name || "Unnamed skill")}</strong><small>${escapeHtml(data.context || category.name)}</small></span>
                            <button class="edit-btn" type="button" onclick="editSkill('${id}')">Edit</button>
                            <button class="delete-btn" type="button" aria-label="Delete ${escapeHtml(data.name || "skill")}" onclick="deleteSkill('${id}')">×</button>
                        </div>
                    `).join("") : `<p class="skill-admin-empty">No skills assigned to this type yet.</p>`}</div>
                </section>
            `;
        }).join("");
    } catch (error) {
        console.error("Could not load skills and skill types.", error);
        container.innerHTML = `<p class="skill-admin-empty">Could not load skill types. Check your Firebase access and reload this page.</p>`;
    }
}

// 🏆 LOAD ACHIEVEMENTS
async function loadAchievements() {
    const container = document.getElementById("adminAchievementsContainer");
    if (!container) return;

    container.innerHTML = "";

    const querySnapshot = await getDocs(collection(db, "achievements"));

    sortByDisplayOrder(querySnapshot.docs).forEach((docSnap) => {
        const data = docSnap.data();
        const id = docSnap.id;

       container.innerHTML += `
<article class="achievement-admin-card">
    <div class="achievement-admin-copy">
        <div class="message-name">${escapeHtml(data.icon || "🏆")} ${escapeHtml(data.title || "Untitled achievement")}</div>
        <div class="message-email">${escapeHtml(data.subtitle || "")}${data.year ? ` · ${escapeHtml(data.year)}` : ""}</div>
        ${data.description ? `<p class="achievement-admin-description">${escapeHtml(data.description)}</p>` : ""}
    </div>
    <div class="achievement-admin-actions">
        <button class="edit-btn" onclick="editAchievement('${id}')">Edit</button>
        <span class="reorder-actions">${reorderButtons("achievements", id)}</span>
        <button class="message-delete" onclick="deleteAchievement('${id}')">Delete</button>
    </div>
</article>
`;
    });
}


// 🔬 LOAD RESEARCH
async function loadResearch() {
    const container = document.getElementById("adminResearchContainer");
    if (!container) return;

    container.innerHTML = "";

    const querySnapshot = await getDocs(collection(db, "research"));

    sortByDisplayOrder(querySnapshot.docs).forEach((docSnap) => {
        const data = docSnap.data();
        const id = docSnap.id;

        container.innerHTML += `
<div class="message-card">

    <button class="message-delete" onclick="deleteResearch('${id}')">
        Delete
    </button>

    <div class="message-name">
        ${escapeHtml(data.icon || "🔬")} ${escapeHtml(data.title)}
    </div>

    <div class="message-email">
        ${escapeHtml(data.subtitle)}
    </div>

    <div class="message-text">
        ${escapeHtml(data.description)}
    </div>

    <div style="margin-top:10px; display:flex; gap:10px; flex-wrap:wrap;">
        ${
            data.paper 
            ? `<a href="${escapeHtml(safeExternalUrl(data.paper))}" target="_blank" rel="noopener noreferrer" class="btn-small">Paper</a>` 
            : ""
        }

        ${
            data.github 
            ? `<a href="${escapeHtml(safeExternalUrl(data.github))}" target="_blank" rel="noopener noreferrer" class="btn-small">GitHub</a>` 
            : ""
        }
    </div>

    <button class="edit-btn" style="margin-top:10px;" 
        onclick="editResearch('${id}')">
        Edit
    </button>
    <span class="reorder-actions">${reorderButtons("research", id)}</span>

</div>
`;
    });
}






// ❌ DELETE FUNCTIONS
window.deleteProject = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;
    await deleteDoc(doc(db, "projects", id));
    alert("Project Deleted");
    loadProjects();
};

window.deleteCertificate = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;
    await deleteDoc(doc(db, "certificates", id));
    alert("Certificate Deleted");
    loadCertificates();
};

window.deleteSkill = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;
    await deleteDoc(doc(db, "skills", id));
    if (editingSkillId === id) {
        editingSkillId = null;
        document.getElementById("skillName").value = "";
        document.getElementById("skillIconUrl").value = "";
        document.getElementById("skillBrandColor").value = "";
        document.getElementById("skillContext").value = "";
        document.getElementById("skillCategory").value = "";
        document.getElementById("addSkillBtn").textContent = "Add Skill";
    }
    alert("Skill Deleted");
    loadSkills();
};

window.deleteAchievement = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;
    await deleteDoc(doc(db, "achievements", id));
    loadAchievements();
};

window.deleteResearch = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;
    await deleteDoc(doc(db, "research", id));
    loadResearch();
};



// ❌ EDIT FUNCTIONS

window.editSkill = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;
    const docSnap = await getDoc(doc(db, "skills", id));
    if (!docSnap.exists()) return;
    const data = docSnap.data();
    document.getElementById("skillName").value = data.name || "";
    const iconUrl = safeExternalUrl(data.iconUrl || data.icon || "");
    document.getElementById("skillIconUrl").value = iconUrl.startsWith("https:") ? iconUrl : "";
    document.getElementById("skillBrandColor").value = /^#[\da-f]{6}$/i.test(String(data.brandColor || "")) ? data.brandColor : "";
    document.getElementById("skillContext").value = data.context || "";
    const categoryName = normalizeSkillCategoryName(data.category || "");
    const category = skillCategories.find(item => item.id === data.categoryId) ||
        skillCategories.find(item => item.name.toLocaleLowerCase() === categoryName.toLocaleLowerCase());
    document.getElementById("skillCategory").value = category?.id || "";
    editingSkillId = id;
    document.getElementById("addSkillBtn").textContent = "Update Skill";
    document.getElementById("skillName").focus();
};

window.editProject = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;

    const docSnap = await getDoc(doc(db, "projects", id));
    if (!docSnap.exists()) return;

    const data = docSnap.data();
    const project = withProjectPresentation(data, id);

    document.getElementById("projectTitle").value = project.title || "";
    document.getElementById("projectYear").value = project.year || "";
    document.getElementById("shortDesc").value = project.shortDesc || "";
    document.getElementById("projectCategory").value = project.category || "";
    document.getElementById("projectFullDesc").value = project.description || "";
    document.getElementById("projectTechStack").value = project.techStack || "";
    document.getElementById("projectDataset").value = project.dataset || "";
    document.getElementById("projectGithub").value = project.github || "";
    document.getElementById("projectLiveWebsite").value = project.liveWebsite || project.website || "";
    document.getElementById("projectPaper").value = project.paper || "";
    const existingResults = Array.isArray(data.screenshots)
        ? data.screenshots
        : typeof data.screenshots === "string" ? data.screenshots.split(",") : [];
    document.getElementById("projectResult1").value = existingResults[0] || "";
    document.getElementById("projectResult2").value = existingResults[1] || "";
    document.getElementById("projectFileName").value = data.fileName || "";

    editingProjectId = id;

    document.getElementById("addProjectBtn").textContent = "Update Project";
};


window.editCertificate = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;

    const docSnap = await getDoc(doc(db, "certificates", id));
    if (!docSnap.exists()) return;

    const data = docSnap.data();

    document.getElementById("certTitle").value = data.title || "";
    document.getElementById("certIssuer").value = data.issuer || "";
    document.getElementById("certFileName").value = data.fileName || "";

    editingCertificateId = id;

    document.getElementById("addCertBtn").textContent = "Update Certificate";
};

window.editAchievement = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;
    const docSnap = await getDoc(doc(db, "achievements", id));
    const data = docSnap.data();

    document.getElementById("achievementIcon").value = data.icon || "";
document.getElementById("achievementTitle").value = data.title || "";
document.getElementById("achievementSubtitle").value = data.subtitle || "";
document.getElementById("achievementDesc").value = data.description || "";
document.getElementById("achievementYear").value = data.year || "";

    editingAchievementId = id;
    document.getElementById("addAchievementBtn").textContent = "Update Achievement";
};

window.editResearch = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;
    const docSnap = await getDoc(doc(db, "research", id));
    const data = docSnap.data();

    document.getElementById("researchIcon").value = data.icon || "";
    document.getElementById("researchTitle").value = data.title || "";
    document.getElementById("researchSubtitle").value = data.subtitle || "";
    document.getElementById("researchDesc").value = data.description || "";
    document.getElementById("researchPaper").value = data.paper || "";
    document.getElementById("researchGithub").value = data.github || "";

    editingResearchId = id;
    document.getElementById("addResearchBtn").textContent = "Update Research";
};







window.deleteMessage = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;
    await deleteDoc(doc(db, "messages", id));
    loadMessages();
};

/* =========================
   GALLERY SECTION
========================= */

const galleryForm = document.getElementById("galleryForm");
const galleryList = document.getElementById("galleryList");

let editingGalleryId = null;

/* =========================
   LOAD GALLERY
========================= */

async function loadGalleryEvents() {

    if (!galleryList) return;

    galleryList.innerHTML = "";

    const snapshot = await getDocs(collection(db, "gallery"));

    sortByDisplayOrder(snapshot.docs).forEach((docSnap) => {

        const data = docSnap.data();

        const id = safeDocumentId(docSnap.id);
        if (!id) return;
        const div = document.createElement("div");

        div.className = "gallery-admin-card";

        div.innerHTML = `

    <div class="gallery-admin-header">
        <div>
            <h3>${escapeHtml(data.title || "Untitled event")}</h3>
            <div class="gallery-meta">📅 ${escapeHtml(data.date || "No date")} · Order ${Number(data.order) || 999}</div>
        </div>
        <div class="gallery-admin-actions">
            <button class="gallery-edit-btn" onclick="editGallery('${id}')">Edit</button>
            <button class="gallery-delete-btn" onclick="deleteGallery('${id}')">Delete</button>
        </div>
    </div>

    ${data.description ? `<p class="gallery-desc">${escapeHtml(String(data.description))}</p>` : ""}
    <div class="gallery-image-count">📷 ${(data.images || []).length} images</div>

`;

        galleryList.appendChild(div);
    });
}

/* =========================
   ADD / UPDATE GALLERY
========================= */

if (galleryForm) {

    galleryForm.addEventListener("submit", async (e) => {

        e.preventDefault();

        const title =
            document.getElementById("galleryTitle").value.trim();

        const date =
            document.getElementById("galleryDate").value.trim();
        
        const orderValue = document.getElementById("galleryOrder").value.trim();
        const order = orderValue === "" ? 999 : Number(orderValue);

        const coverImage =
            document.getElementById("galleryCoverImage").value.trim();

        const description =
            document.getElementById("galleryDescription").value.trim();

        const images =
            document.getElementById("galleryImages")
            .value
            .split(",")
            .map(img => img.trim())
            .filter(img => img !== "");
        const safeImages = images.map(safeGalleryPath).filter(Boolean);
        const coverInput = coverImage;
        const safeCover = coverInput ? safeGalleryPath(coverInput) : "";

        if (!title || !date || !Number.isFinite(order) || safeImages.length !== images.length || (coverInput && !safeCover) || [...safeImages, safeCover].filter(Boolean).some(path => !/\.(png|jpe?g|webp|gif)$/i.test(path))) {
            alert("Enter an event title and date, and use image paths inside assets/gallery/.");
            return;
        }

        const missingGalleryFile = await missingAsset([...safeImages, safeCover]);
        if (missingGalleryFile) {
            alert(`Image not found: ${missingGalleryFile}. Publish it first and check the path.`);
            return;
        }

        const galleryData = {
            title,
            date,
            description,
            images: safeImages,
            coverImage: safeCover || safeImages[0] || "",
            order,
            updatedAt: new Date()
        };

        try {
            
            console.log(
                "Submit Clicked. editingGalleryId =",
                editingGalleryId
            );
            // 🔁 UPDATE MODE
            if (editingGalleryId) {

                await updateDoc(
                    doc(db, "gallery", editingGalleryId),
                    galleryData
                );

                editingGalleryId = null;

                document.getElementById("addGalleryBtn")
                    .textContent = "Add Gallery Event";

                alert("Gallery Event Updated");

            } else {

                // ➕ ADD MODE
                await addDoc(
                    collection(db, "gallery"),
                    {
                        ...galleryData,
                        createdAt: new Date()
                    }
                );

                alert("Gallery Event Added");
            }

            galleryForm.reset();

            loadGalleryEvents();

        } catch (error) {

            console.error(error);
            alert("Error saving gallery event");
        }
    });
}

/* =========================
   DELETE GALLERY
========================= */

window.deleteGallery = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;

    const confirmDelete =
        confirm("Delete this gallery event?");

    if (!confirmDelete) return;

    await deleteDoc(doc(db, "gallery", id));

    loadGalleryEvents();
};

/* =========================
   EDIT GALLERY
========================= */

window.editGallery = async function(id) {
    id = safeDocumentId(id);
    if (!id) return;

    const docSnap =
        await getDoc(doc(db, "gallery", id));

    if (!docSnap.exists()) return;

    const data = docSnap.data();

    document.getElementById("galleryTitle").value =
        data.title || "";

    document.getElementById("galleryDate").value =
        data.date || "";
    
    document.getElementById("galleryOrder").value =
        data.order ?? "";

    document.getElementById("galleryCoverImage").value =
        data.coverImage || (data.images || [])[0] || "";

    document.getElementById("galleryDescription").value =
        data.description || "";

    document.getElementById("galleryImages").value =
        (data.images || []).join(", ");

    editingGalleryId = id;

    console.log("Editing Gallery:", id);
    console.log("editingGalleryId =", editingGalleryId);

    document.getElementById("addGalleryBtn")
        .textContent = "Update Gallery Event";
};



/* =========================
   DELETE ALL GALLERY EVENTS
========================= */

const deleteAllGalleryBtn =
document.getElementById("deleteAllGalleryBtn");

if(deleteAllGalleryBtn){

    deleteAllGalleryBtn.addEventListener(
        "click",
        async ()=>{

            const confirmDelete = confirm(
                "Delete ALL gallery events permanently?"
            );

            if(!confirmDelete) return;

            try{

                const snapshot =
                    await getDocs(
                        collection(db,"gallery")
                    );

                for(const docSnap of snapshot.docs){

                    await deleteDoc(
                        doc(
                            db,
                            "gallery",
                            docSnap.id
                        )
                    );
                }

                alert("All gallery events deleted.");

                loadGalleryEvents();

            }catch(error){

                console.error(error);

                alert(
                    "Error deleting gallery events."
                );
            }
        }
    );
}

/* =========================
   INITIAL LOAD
========================= */
