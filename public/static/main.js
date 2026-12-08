
/* FLUX — Main interactions */

const $ = (selector) => document.querySelector(selector);

// Modal controls
const overlay = $("#dropOverlay");

function openFlux() {
    overlay.classList.add("active");
}

function closeFlux() {
    overlay.classList.remove("active");
}

$("#startButton").addEventListener("click", openFlux);
$("#navEnter").addEventListener("click", openFlux);
$("#closeDrop").addEventListener("click", closeFlux);

// Close when clicking outside the panel
overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closeFlux();
});

// Escape key
document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeFlux();
});

// File selection
const fileInput = $("#fileInput");
const dropZone = $("#dropZone");
const selectedFiles = $("#selectedFiles");

$("#selectFiles").addEventListener("click", () => {
    fileInput.click();
});

function showFiles(files) {
    if (!files.length) return;

    const totalSize = [...files].reduce(
        (total, file) => total + file.size, 0
    );

    const formattedSize = totalSize < 1024 * 1024
        ? `${(totalSize / 1024).toFixed(1)} KB`
        : `${(totalSize / (1024 * 1024)).toFixed(2)} MB`;

    selectedFiles.innerHTML = `
        <strong>${files.length} file(s) selected</strong><br>
        Total size: ${formattedSize}<br>
        ${[...files].map(file =>
            `<div>${escapeHTML(file.name)}</div>`
        ).join("")}
    `;
}

function escapeHTML(value) {
    return value.replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[char]);
}

fileInput.addEventListener("change", () => {
    showFiles(fileInput.files);
});

// Drag and drop
["dragenter", "dragover"].forEach(eventName => {
    dropZone.addEventListener(eventName, event => {
        event.preventDefault();
        dropZone.classList.add("dragging");
    });
});

["dragleave", "drop"].forEach(eventName => {
    dropZone.addEventListener(eventName, event => {
        event.preventDefault();
        dropZone.classList.remove("dragging");
    });
});

dropZone.addEventListener("drop", event => {
    showFiles(event.dataTransfer.files);
});

// Ambient particles
const canvas = $("#particles");
const ctx = canvas.getContext("2d");

let particles = [];
let width = 0;
let height = 0;

function resizeCanvas() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);

    width = window.innerWidth;
    height = window.innerHeight;

    canvas.width = width * ratio;
    canvas.height = height * ratio;

    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    particles = Array.from({ length: Math.min(85, Math.floor(width / 12)) }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        size: Math.random() * 1.5 + .3,
        speed: Math.random() * .35 + .08,
        opacity: Math.random() * .6 + .15
    }));
}

function animateParticles() {
    ctx.clearRect(0, 0, width, height);

    particles.forEach(p => {
        p.y -= p.speed;

        if (p.y < -5) {
            p.y = height + 5;
            p.x = Math.random() * width;
        }

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(218, 181, 111, ${p.opacity})`;
        ctx.fill();
    });

    requestAnimationFrame(animateParticles);
}

window.addEventListener("resize", resizeCanvas);

resizeCanvas();
animateParticles();

// Smooth reveal for the about section
const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
        if (entry.isIntersecting) {
            entry.target.style.opacity = "1";
            entry.target.style.transform = "translateY(0)";
            observer.unobserve(entry.target);
        }
    });
}, { threshold: 0.15 });

document.querySelectorAll(".feature-card").forEach(card => {
    card.style.opacity = "0";
    card.style.transform = "translateY(25px)";
    card.style.transition = "opacity .8s, transform .8s";
    observer.observe(card);
});
