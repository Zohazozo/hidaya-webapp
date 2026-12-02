/* Hidaya's browser client. It talks to the Flask API; account and listing data live in the database. */
"use strict";

const state = {
  user: null,
  csrf: document.querySelector("meta[name='csrf-token']").content,
  page: "home",
  browseKind: "surplus",
  conversationRole: "all",
  searchTerm: "",
  category: "",
  directoryQuery: "",
  directoryType: "all",
  signupRole: "person",
  currentConversation: null,
  requestKind: "surplus",
  pickupOpen: false,
  nearbyPlaces: [],
  locationError: "",
  installPrompt: null
};

const CATEGORIES = ["Medical", "Hygiene", "Food & water", "School & office", "Household", "Equipment", "Other"];
const UNITS = ["items", "boxes", "cases", "kits", "units", "packs", "bottles", "pallets"];
const PLACE_TYPES = ["Park", "Cafe", "Public library", "Community center"];
const CATEGORY_ICONS = {
  "Medical": "🩹",
  "Hygiene": "🧼",
  "Food & water": "🥫",
  "School & office": "📚",
  "Household": "🏠",
  "Equipment": "🧰",
  "Other": "🎁"
};
const CATEGORY_TONES = {
  "Medical": "tone-blue",
  "Hygiene": "tone-pink",
  "Food & water": "tone-gold",
  "School & office": "tone-violet",
  "Household": "tone-green",
  "Equipment": "tone-blue",
  "Other": "tone-coral"
};
const $ = (selector, root) => (root || document).querySelector(selector);
const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));

/* Escape values before inserting API data into a small HTML template. */
function esc(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
    return {"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"}[char];
  });
}

function initials(value) {
  return String(value || "H").trim().split(/\s+/).slice(0, 2).map(function (part) {
    return part.charAt(0);
  }).join("").toUpperCase() || "H";
}

function userLabel(user) {
  return user ? (user.organization_name || user.name || "Community member") : "Community member";
}

function niceDate(value, withTime) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const options = withTime ? {month: "short", day: "numeric", hour: "numeric", minute: "2-digit"} : {month: "short", day: "numeric", year: "numeric"};
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

function timeAgo(value) {
  if (!value) return "Recently";
  const date = new Date(value);
  const days = Math.max(0, Math.floor((Date.now() - date.getTime()) / 86400000));
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return days + " days ago";
  return niceDate(value, false);
}

function showToast(message, type) {
  const root = $("#toast-root");
  const toast = document.createElement("div");
  toast.className = "toast" + (type === "error" ? " error" : "");
  toast.textContent = message;
  root.appendChild(toast);
  window.setTimeout(function () { toast.remove(); }, 3800);
}

/* Send JSON or form data with same-origin cookies and the CSRF token. */
async function api(path, options) {
  options = options || {};
  const method = (options.method || "GET").toUpperCase();
  const headers = Object.assign({"Accept": "application/json"}, options.headers || {});
  let body = options.body;
  if (body && !(body instanceof FormData) && typeof body !== "string") {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) headers["X-CSRF-Token"] = state.csrf;
  const response = await fetch(path, {method: method, headers: headers, body: body, credentials: "same-origin"});
  const contentType = response.headers.get("content-type") || "";
  const result = contentType.includes("application/json") ? await response.json() : {};
  if (!response.ok) {
    if (response.status === 401 && state.user) {
      state.user = null;
      setLoggedOut();
      try {
        const sessionResponse = await fetch("/api/session", {credentials: "same-origin"});
        const sessionData = await sessionResponse.json();
        state.csrf = sessionData.csrf_token;
      } catch (_error) {
        // The sign-in screen remains usable after a temporary network failure.
      }
    }
    throw new Error(result.error || "Something went wrong. Please try again.");
  }
  return result;
}

async function refreshSession() {
  const result = await api("/api/session");
  state.user = result.user;
  state.csrf = result.csrf_token;
}

function setLoggedOut() {
  $("#workspace-view").classList.add("hidden");
  $("#auth-view").classList.add("hidden");
  $("#welcome-view").classList.remove("hidden");
  closeModal();
}

function setLoggedIn() {
  $("#welcome-view").classList.add("hidden");
  $("#auth-view").classList.add("hidden");
  $("#workspace-view").classList.remove("hidden");
  const name = userLabel(state.user);
  $("#sidebar-name").textContent = name;
  $("#sidebar-role").textContent = state.user.account_type === "organization" ? (state.user.organization_type || "Organization") : "Individual · receives supplies";
  $("#sidebar-avatar").textContent = initials(name);
  $("#top-avatar").textContent = initials(name);
  renderPage("home");
  refreshBadges();
}

function showAuth(mode, accountType) {
  if (mode === "signup") state.signupRole = accountType || state.signupRole || "person";
  $("#welcome-view").classList.add("hidden");
  $("#workspace-view").classList.add("hidden");
  const view = $("#auth-view");
  view.classList.remove("hidden");
  const isSignup = mode === "signup";
  view.innerHTML = [
    "<main class='auth-card'>",
    "<div class='auth-top'><button class='back-link' type='button' data-action='back-welcome'><span aria-hidden='true'>←</span> Back</button>",
    "<a class='brand' href='/'><img class='brand-mark' src='/static/icons/hidaya.svg' alt=''><span>hidaya<span class='brand-period'>.</span></span></a></div>",
    "<h1>", isSignup ? "Create your account" : "Welcome back", "</h1>",
    "<p class='auth-intro'>", isSignup ? "Join the Hidaya community. Choose the account type that describes how you will use the platform." : "Sign in to continue sharing and finding community supplies.", "</p>",
    isSignup ? signupFormHtml(state.signupRole) : signinFormHtml(),
    "<p class='auth-switch'>", isSignup ? "Already registered? " : "New to Hidaya? ",
    "<button class='text-button' type='button' data-action='switch-auth' data-mode='", isSignup ? "signin" : "signup", "'>", isSignup ? "Sign in" : "Create an account", "</button></p>",
    "<p class='auth-footnote'>Prototype accounts are stored in the app database. No verification email is sent.</p>",
    "</main>"
  ].join("");
  view.dataset.mode = mode;
  if (isSignup) syncSignupRole(state.signupRole);
  view.focus({preventScroll: true});
}

function signupFormHtml(accountType) {
  const isOrganization = accountType === "organization";
  return [
    "<form id='signup-form' class='app-form'>",
    "<div class='form-grid'>",
    "<div class='field'><label for='first-name'>First name</label><input id='first-name' name='first_name' autocomplete='given-name' maxlength='60' required placeholder='First name'></div>",
    "<div class='field'><label for='last-name'>Last name</label><input id='last-name' name='last_name' autocomplete='family-name' maxlength='60' required placeholder='Last name'></div>",
    "</div>",
    "<div class='field'><label for='signup-email'>Work or personal email</label><input id='signup-email' name='email' type='email' autocomplete='email' maxlength='254' required placeholder='you@example.org'></div>",
    "<div class='field'><label for='signup-password'>Password</label><input id='signup-password' name='password' type='password' autocomplete='new-password' minlength='8' required placeholder='At least 8 characters'><small class='field-help'>Use a unique password. Hidaya stores a one-way password hash.</small></div>",
    "<span class='field-label'>Choose your account type</span>",
    "<div class='role-picker'>",
    "<label class='role-option ", isOrganization ? "" : "selected", "' id='person-option'><input type='radio' name='account_type' value='person' ", isOrganization ? "" : "checked", " hidden><strong>Individual</strong><small>Request and receive supplies. Individual accounts cannot donate.</small></label>",
    "<label class='role-option ", isOrganization ? "selected" : "", "' id='organization-option'><input type='radio' name='account_type' value='organization' ", isOrganization ? "checked" : "", " hidden><strong>Organization</strong><small>Donate supplies, request supplies, and manage listings.</small></label>",
    "</div>",
    "<div id='organization-fields' class='", isOrganization ? "" : "hidden", "'>",
    "<div class='field'><label for='organization-name'>Organization name</label><input id='organization-name' name='organization_name' maxlength='120' ", isOrganization ? "required" : "", " placeholder='e.g. Westside Community Health'></div>",
    "<div class='field'><label for='organization-type'>Organization type</label><select id='organization-type' name='organization_type' ", isOrganization ? "required" : "", "><option value=''>Choose a type</option><option>School club</option><option>Nonprofit</option><option>Hospital</option><option>Clinic</option><option>School</option><option>Shelter</option><option>Food bank</option><option>Community organization</option><option>Other organization</option></select><small class='field-help'>Organization details are self-declared in this early version; Hidaya has not independently verified them.</small></div>",
    "</div>",
    "<div class='field'><label for='signup-city'>City</label><input id='signup-city' name='city' autocomplete='address-level2' maxlength='100' required placeholder='City, State'></div>",
    "<div class='safety-notice safety-notice-strong'><strong>Safety for pickups</strong><ul><li>Arrange exchanges in a public, staffed place such as a library, cafe, community center, or park.</li><li>Nearby suggestions use your location only when you ask for them. Confirm the place is open and suitable.</li><li>Do not put home addresses, phone numbers, or sensitive details in a post.</li></ul><p>Hidaya does not verify users, listings, or venues, and does not supervise exchanges.</p></div>",
    "<label class='check-row'><input type='checkbox' name='safety_ack' required><span>I have read this safety notice and understand that I arrange exchanges using my own judgment.</span></label>",
    "<button class='button button-primary button-block button-large' type='submit'>Create account <span aria-hidden='true'>→</span></button>",
    "</form>"
  ].join("");
}

function syncSignupRole(accountType) {
  const isOrganization = accountType === "organization";
  const personInput = $("#person-option input");
  const organizationInput = $("#organization-option input");
  if (!personInput || !organizationInput) return;
  personInput.checked = !isOrganization;
  organizationInput.checked = isOrganization;
  $("#person-option").classList.toggle("selected", !isOrganization);
  $("#organization-option").classList.toggle("selected", isOrganization);
  $("#organization-fields").classList.toggle("hidden", !isOrganization);
  $("#organization-name").required = isOrganization;
  $("#organization-type").required = isOrganization;
  state.signupRole = isOrganization ? "organization" : "person";
}

function signinFormHtml() {
  return [
    "<form id='signin-form' class='app-form'>",
    "<div class='field'><label for='signin-email'>Email</label><input id='signin-email' name='email' type='email' autocomplete='email' required placeholder='you@example.org'></div>",
    "<div class='field'><label for='signin-password'>Password</label><input id='signin-password' name='password' type='password' autocomplete='current-password' required placeholder='Your password'></div>",
    "<button class='button button-primary button-block button-large' type='submit'>Sign in</button>",
    "</form>"
  ].join("");
}

async function renderPage(page) {
  if (!state.user) return;
  state.page = page;
  closeModal();
  $$(".nav-item, .mobile-nav-item").forEach(function (button) {
    button.classList.toggle("active", button.dataset.page === page);
  });
  $("#view-root").innerHTML = "<div class='empty-state'><div class='empty-illustration'>⌕</div><h3>Loading Hidaya</h3><p>Getting the latest community listings.</p></div>";
  $("#view-root").focus({preventScroll: true});
  try {
    if (page === "home") await renderHome();
    else if (page === "browse") await renderBrowse();
    else if (page === "conversations") await renderConversations();
    else if (page === "directory") await renderDirectory();
    else await renderProfile();
  } catch (error) {
    $("#view-root").innerHTML = errorPanel(error.message);
  }
}

function categoryIcon(category) {
  return CATEGORY_ICONS[category] || CATEGORY_ICONS.Other;
}

function categoryTone(category) {
  return CATEGORY_TONES[category] || CATEGORY_TONES.Other;
}

async function loadPublicPreview() {
  const target = $("#public-listing-preview");
  if (!target) return;
  try {
    const data = await api("/api/public-preview");
    const offers = data.offers || [];
    target.innerHTML = offers.length ? offers.map(function (item) {
      return "<button class='preview-item preview-item-button' type='button' data-action='open-signup' data-role='person'>" +
        "<span class='preview-icon " + categoryTone(item.category) + "' aria-hidden='true'>" + categoryIcon(item.category) + "</span>" +
        "<span class='preview-item-copy'><strong>" + esc(item.item_name) + "</strong><small>" + esc(item.quantity + " " + item.unit) + " · " + esc(item.organization_name) + " · " + esc(item.city) + "</small></span>" +
        "<span class='pill pill-blue'>View</span></button>";
    }).join("") : "<div class='preview-empty'><span aria-hidden='true'>📦</span><strong>Supplies will appear here</strong><small>When an organization shares an offer, you can preview it here before joining.</small></div>";
  } catch (_error) {
    target.innerHTML = "<div class='preview-empty'><strong>Supply preview is unavailable</strong><small>Please try again in a moment.</small></div>";
  }
}

function pageHeading(title, description, actionHtml) {
  return "<div class='page-heading'><div><h1>" + esc(title) + "</h1><p>" + esc(description) + "</p></div>" + (actionHtml || "") + "</div>";
}

function errorPanel(message) {
  return "<div class='empty-state'><div class='empty-illustration'>!</div><h3>Could not load this page</h3><p>" + esc(message) + "</p><button class='button button-outline button-small' data-action='retry-page'>Try again</button></div>";
}

function emptyState(title, description, actionLabel, action) {
  return "<div class='empty-state'><div class='empty-illustration'>✦</div><h3>" + esc(title) + "</h3><p>" + esc(description) + "</p>" +
    (actionLabel ? "<button class='button button-primary button-small' data-action='" + esc(action) + "'>" + esc(actionLabel) + "</button>" : "") + "</div>";
}

async function renderHome() {
  const data = await api("/api/home");
  const org = state.user.account_type === "organization";
  const actions = "<button class='button button-primary' data-action='go-browse' data-kind='surplus'>Browse supplies</button>" +
    "<button class='button button-outline' data-action='new-listing' data-kind='need'>Post a need</button>" +
    (org ? "<button class='button button-gold' data-action='new-listing' data-kind='surplus'>Give supplies</button>" : "");
  const hours = new Date().getHours();
  const greeting = hours < 12 ? "Good morning" : (hours < 18 ? "Good afternoon" : "Good evening");
  const recent = (data.surplus || []).slice(0, 3).map(listingCard).join("");
  const nearby = (data.nearby || []).map(listingCard).join("");
  const needCards = (data.needs || []).slice(0, 3).map(listingCard).join("");
  const matchCards = (data.matches || []).map(listingCard).join("");
  const categoryButtons = CATEGORIES.map(function (category) {
    return "<button class='category-chip " + categoryTone(category) + "' data-action='home-category' data-category='" + esc(category) + "'><span aria-hidden='true'>" + categoryIcon(category) + "</span>" + esc(category) + "</button>";
  }).join("");
  $("#view-root").innerHTML = [
    "<section class='home-hero'><div><p class='welcome-line'>", greeting, ", <strong>", esc(state.user.first_name), "</strong></p>",
    "<h1 class='hero-title'>What are you looking for today?</h1><p class='hero-copy'>Find useful supplies or share what your community needs.</p></div>",
    "<div class='quick-actions'>", actions, "</div></section>",
    "<section class='category-strip' aria-label='Browse by category'><div class='section-heading'><div><h2>Explore categories</h2><p>Choose a category to filter available supplies.</p></div></div><div class='category-list'>", categoryButtons, "</div></section>",
    renderListingSection("Recently added", "Fresh supplies shared by organizations", recent, (data.surplus || []).length, "surplus"),
    renderListingSection("Near you · " + state.user.city, "Offers in your city; precise location is not used for this list.", nearby, nearby ? (data.nearby || []).length : 0, "surplus"),
    renderListingSection("Community needs", "Requests from individuals and organizations", needCards, (data.needs || []).length, "need"),
    (matchCards ? renderListingSection("Recommended matches", "Listings in categories you already use", matchCards, data.matches.length, null) : "")
  ].join("");
}

function renderListingSection(title, subtitle, cards, count, kind) {
  return "<section class='section-block'><div class='section-heading'><div><h2>" + esc(title) + "</h2><p>" + esc(subtitle) + "</p></div>" +
    "<button class='section-link' data-action='go-browse' data-kind='" + esc(kind || "surplus") + "'>View all <span aria-hidden='true'>→</span></button>" +
    "</div>" + (cards ? "<div class='cards-grid'>" + cards + "</div>" : emptyState("Nothing posted yet", "New supplies and requests will appear here as soon as the community shares them.", null, null)) + "</section>";
}

function listingCard(item) {
  const kind = item.kind === "surplus" ? "Surplus" : "Need";
  const photo = item.photo_url ? "<img src='" + esc(item.photo_url) + "' alt='Photo of " + esc(item.item_name) + "' loading='lazy'>" : categoryIcon(item.category);
  const meta = item.kind === "surplus" ? (item.condition || "Supply") : (item.priority || "Need");
  const quantity = item.quantity + " " + item.unit;
  const action = item.is_mine ? "<button class='button button-outline open-button' data-action='listing-detail' data-id='" + item.id + "'>View</button>" :
    "<button class='button button-primary open-button' data-action='listing-detail' data-id='" + item.id + "'>" + (item.kind === "surplus" ? "Request" : (state.user.account_type === "organization" ? "Offer" : "View")) + "</button>";
  const closeButton = item.is_mine && item.status === "open" ? "<button class='button button-quiet open-button' data-action='close-listing' data-id='" + item.id + "' title='Close listing'>Close</button>" : "";
  return [
    "<article class='listing-card'><div class='listing-photo ", categoryTone(item.category), "'>", photo, "</div><div class='listing-body'>",
    "<div class='listing-meta'><span class='pill ", item.kind === "surplus" ? "pill-blue" : "pill-amber", "'>", kind, "</span><span class='pill pill-gray'>", esc(meta), "</span></div>",
    "<h3>", esc(item.item_name), "</h3><p>", esc(item.details), "</p>",
    "<div class='listing-owner'><span class='owner-avatar'>", esc(initials(item.owner_name)), "</span><span class='owner-text'>", esc(item.owner_name), " · ", esc(item.city), "</span></div>",
    "<div class='listing-footer'><span class='listing-quantity'>", esc(quantity), "</span><div class='listing-controls'>",
    "<button class='save-button ", item.is_saved ? "saved" : "", "' data-action='favorite' data-id='", item.id, "' aria-label='", item.is_saved ? "Remove saved listing" : "Save listing", "' title='", item.is_saved ? "Saved" : "Save listing", "'>", item.is_saved ? "♥" : "♡", "</button>",
    closeButton, action, "</div></div></div></article>"
  ].join("");
}

async function renderBrowse() {
  const query = state.searchTerm.trim();
  const categoryQuery = state.category ? "&category=" + encodeURIComponent(state.category) : "";
  const data = await api("/api/listings?kind=" + encodeURIComponent(state.browseKind) + "&q=" + encodeURIComponent(query) + categoryQuery);
  const cards = data.listings.map(listingCard).join("");
  const title = state.browseKind === "surplus" ? "Browse surplus" : "Browse community needs";
  $("#view-root").innerHTML = [
    pageHeading(title, "Search active listings from organizations and community members.", state.user.account_type === "organization" || state.browseKind === "need" ? "<div class='heading-actions'><button class='button button-primary' data-action='new-listing' data-kind='" + (state.user.account_type === "organization" ? state.browseKind : "need") + "'>＋ Post a listing</button></div>" : ""),
    "<div class='filter-bar'><div class='segmented' role='tablist' aria-label='Listing type'>",
    "<button class='segment-button ", state.browseKind === "surplus" ? "active" : "", "' data-action='browse-kind' data-kind='surplus' role='tab' aria-selected='", state.browseKind === "surplus", "'>Surplus</button>",
    "<button class='segment-button ", state.browseKind === "need" ? "active" : "", "' data-action='browse-kind' data-kind='need' role='tab' aria-selected='", state.browseKind === "need", "'>Needs</button></div>",
    "<label class='filter-search'><span aria-hidden='true'>⌕</span><input id='browse-search' type='search' value='", esc(query), "' placeholder='Search keywords'></label>",
    "<select id='category-filter' class='filter-select' aria-label='Filter by category'><option value=''>All categories</option>", CATEGORIES.map(function (category) { return "<option value='" + esc(category) + "' " + (state.category === category ? "selected" : "") + ">" + esc(category) + "</option>"; }).join(""), "</select>",
    "</div>",
    cards ? "<div class='cards-grid'>" + cards + "</div>" : emptyState("No matching listings", "Try a different keyword or category. New posts will show up here as soon as they are shared.", state.browseKind === "surplus" && state.user.account_type !== "organization" ? "" : "Post a listing", state.browseKind === "surplus" && state.user.account_type !== "organization" ? "" : "new-listing")
  ].join("");
}

async function renderConversations() {
  const data = await api("/api/conversations?role=" + encodeURIComponent(state.conversationRole));
  const cards = data.conversations.map(function (conversation) {
    const last = conversation.latest_message ? conversation.latest_message.body : "Conversation started";
    const roleLabel = conversation.role === "giving" ? "You are giving" : "You are receiving";
    return "<button class='conversation-card' data-action='conversation-detail' data-id='" + conversation.id + "'>" +
      "<span class='conversation-avatar'>" + (conversation.role === "giving" ? "↗" : "♡") + "</span>" +
      "<span class='conversation-info'><strong>" + esc(conversation.listing_name) + " · " + esc(conversation.other_name) + "</strong><p>" + esc(last) + "</p><span class='conversation-sub'>" + esc(roleLabel) + " · " + esc(timeAgo(conversation.updated_at)) + "</span></span>" +
      "<span class='conversation-side'><span class='status-pill status-" + esc(conversation.status) + "'>" + esc(statusLabel(conversation.status)) + "</span><span class='conversation-sub'>" + esc(conversation.quantity + " " + conversation.unit) + "</span></span></button>";
  }).join("");
  $("#view-root").innerHTML = [
    pageHeading("Requests & conversations", "Track Requested → Matched → Pickup set → Transferred and message the other account."),
    "<div class='filter-bar'><div class='segmented'>",
    ["all", "giving", "receiving"].map(function (role) {
      const label = role.charAt(0).toUpperCase() + role.slice(1);
      return "<button class='segment-button " + (state.conversationRole === role ? "active" : "") + "' data-action='conversation-role' data-role='" + role + "'>" + label + "</button>";
    }).join(""),
    "</div></div>",
    cards ? "<div class='conversation-list'>" + cards + "</div>" : emptyState("No requests yet", "Requests you send and responses you receive will appear here with their status and messages.", "Browse supplies", "go-browse")
  ].join("");
}

function statusLabel(value) {
  return ({requested: "Requested", matched: "Matched", pickup_set: "Pickup set", transferred: "Transferred", declined: "Declined"})[value] || value;
}

async function renderDirectory() {
  const data = await api("/api/directory?q=" + encodeURIComponent(state.directoryQuery) + "&type=" + encodeURIComponent(state.directoryType));
  const cards = data.organizations.map(function (org) {
    const name = org.organization_name || org.name;
    return "<article class='org-card'><span class='org-avatar'>" + esc(initials(name)) + "</span><div class='org-info'><h3>" + esc(name) + "</h3><p>" + esc(org.organization_type || "Organization") + " · " + esc(org.city) + "</p><div class='org-meta'><span class='pill pill-blue'>" + esc(org.open_listings) + " open listing" + (org.open_listings === 1 ? "" : "s") + "</span><span class='pill pill-gray'>Community account</span></div></div></article>";
  }).join("");
  $("#view-root").innerHTML = [
    pageHeading("Organization directory", "Browse organizations and nonprofits with Hidaya accounts."),
    "<div class='filter-bar directory-filter'><div class='segmented' aria-label='Organization type'>",
    "<button class='segment-button ", state.directoryType === "all" ? "active" : "", "' data-action='directory-type' data-type='all'>All organizations</button>",
    "<button class='segment-button ", state.directoryType === "nonprofit" ? "active" : "", "' data-action='directory-type' data-type='nonprofit'>Nonprofits</button></div>",
    "<label class='filter-search'><span aria-hidden='true'>⌕</span><input id='directory-search' type='search' value='" + esc(state.directoryQuery) + "' placeholder='Search name, type, or city'></label></div>",
    cards ? "<div class='directory-grid'>" + cards + "</div>" : emptyState(state.directoryType === "nonprofit" ? "No nonprofits listed yet" : "No organizations found", "The directory shows accounts created on Hidaya. Organization types are self-declared and have not been independently verified.")
  ].join("");
}

function impactHtml(ripple) {
  const badges = [
    {name: "First connection", icon: "✦", threshold: ripple.completed_exchanges >= 1},
    {name: "Community giver", icon: "♡", threshold: ripple.items_redirected >= 5},
    {name: "Reliable partner", icon: "♧", threshold: ripple.completed_exchanges >= 5}
  ];
  return "<section class='impact-panel'><div class='impact-top'><div><h2>Your Ripple impact</h2><p>Your completed exchanges help useful items reach the people and organizations that need them.</p></div><span class='impact-spark' aria-hidden='true'>✦</span></div>" +
    "<div class='impact-metrics'><div class='impact-metric tone-blue'><span aria-hidden='true'>📦</span><strong>" + esc(ripple.items_redirected) + "</strong><small>Items redirected</small></div>" +
    "<div class='impact-metric tone-pink'><span aria-hidden='true'>♡</span><strong>" + esc(ripple.needs_met) + "</strong><small>Needs met</small></div>" +
    "<div class='impact-metric tone-gold'><span aria-hidden='true'>🏢</span><strong>" + esc(ripple.organizations_supported) + "</strong><small>Organizations supported</small></div>" +
    "<div class='impact-metric tone-violet'><span aria-hidden='true'>🔥</span><strong>" + esc(ripple.streak_days) + " days</strong><small>Current streak</small></div></div>" +
    "<div class='progress-heading'><strong>Progress to your next badge</strong><span>" + esc(ripple.progress_percent) + "%</span></div><progress class='impact-progress' value='" + esc(ripple.progress_percent) + "' max='100' aria-label='Progress toward next Ripple milestone'></progress>" +
    "<div class='progress-caption'><span>" + esc(ripple.completed_exchanges) + " completed exchange" + (ripple.completed_exchanges === 1 ? "" : "s") + "</span><span>Next milestone: " + esc(ripple.next_badge_goal) + "</span></div>" +
    "<div class='badge-row'>" + badges.map(function (badge) { return "<span class='impact-badge " + (badge.threshold ? "" : "locked") + "'>" + badge.icon + " " + esc(badge.name) + (badge.threshold ? " ✓" : " · in progress") + "</span>"; }).join("") + "</div></section>";
}

async function renderProfile() {
  const data = await api("/api/profile");
  const user = data.user;
  const name = userLabel(user);
  const myListings = data.listings.map(function (item) {
    return "<div class='profile-list-item'><span class='owner-avatar'>" + (item.kind === "surplus" ? "↗" : "♡") + "</span><span><strong>" + esc(item.item_name) + " (" + esc(item.kind === "surplus" ? "giving" : "need") + ")</strong><small>" + esc(item.quantity + " " + item.unit) + " · " + esc(statusLabel(item.status)) + "</small></span>" +
      "<button class='button button-outline button-small' data-action='listing-detail' data-id='" + item.id + "'>Open</button></div>";
  }).join("");
  const savedListings = data.saved.map(function (item) {
    return "<div class='profile-list-item'><span class='owner-avatar'>♡</span><span><strong>" + esc(item.item_name) + "</strong><small>" + esc(item.owner_name) + " · " + esc(item.city) + "</small></span><button class='button button-outline button-small' data-action='listing-detail' data-id='" + item.id + "'>View</button></div>";
  }).join("");
  const accountType = user.account_type === "organization" ? (user.organization_type || "Organization") : "Individual · recipient account";
  const roleAction = user.account_type === "organization" ? "Can donate and receive" : "Can receive supplies";
  $("#view-root").innerHTML = [
    pageHeading("Profile & impact", "Manage your listings and see the community impact you have helped create.", "<div class='heading-actions'><button class='button button-outline button-small' data-action='signout'>Sign out</button></div>"),
    "<section class='profile-header'><span class='profile-avatar'>" + esc(initials(name)) + "</span><div><h2>" + esc(name) + "</h2><p>" + esc(accountType) + " · " + esc(user.city) + "</p><p>" + esc(user.email || "") + " · " + esc(roleAction) + "</p></div></section>",
    impactHtml(data.ripple),
    "<div class='profile-columns'><section class='section-block'><div class='section-heading'><div><h2>Your posts</h2><p>Current and past listings</p></div><button class='section-link' data-action='new-listing'>＋ New post</button></div><div class='profile-list'>" + (myListings || emptyState("No posts yet", "Post a need so an organization can respond.", "Post a need", "new-listing")) + "</div></section>",
    "<section class='section-block'><div class='section-heading'><div><h2>Saved listings</h2><p>Supplies and needs you bookmarked</p></div></div><div class='profile-list'>" + (savedListings || emptyState("Nothing saved yet", "Save a listing to come back to it later.", "Browse listings", "go-browse")) + "</div></section></div>",
    "<section class='section-block'><div class='section-heading'><div><h2>Settings & safety</h2><p>How Hidaya handles your account and meetups</p></div></div>",
    "<div class='settings-list'><div class='settings-row'><span>Notifications and request updates</span><button class='button button-outline button-small' data-action='notifications'>Open inbox</button></div>",
    "<div class='settings-row'><span>Public pickup places</span><span class='pill pill-green'>Required for scheduled transfers</span></div>",
    "<div class='settings-row'><span>Location</span><small class='field-help'>Used only when you tap Find with my location. Not saved by Hidaya.</small></div>",
    "<div class='settings-row'><span>Sign out from this device</span><button class='button button-danger button-small' data-action='signout'>Sign out</button></div></div></section>"
  ].join("");
}

async function refreshBadges() {
  if (!state.user) return;
  try {
    const data = await api("/api/conversations?role=all");
    const count = data.conversations.filter(function (item) {
      return item.status === "requested" || item.status === "matched" || item.status === "pickup_set";
    }).length;
    const badge = $("#conversation-badge");
    badge.textContent = count;
    badge.classList.toggle("hidden", count < 1);
    const notices = await api("/api/notifications");
    $("#notification-dot").classList.toggle("hidden", !notices.notifications.some(function (note) { return !note.is_read; }));
  } catch (_error) {
    // A badge refresh should never block the main page.
  }
}

function closeModal() {
  $("#modal-root").innerHTML = "";
  state.currentConversation = null;
  state.pickupOpen = false;
  state.nearbyPlaces = [];
  state.locationError = "";
}

async function openListing(id) {
  try {
    const data = await api("/api/listings/" + id);
    renderListingModal(data.listing);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderListingModal(item) {
  state.requestKind = item.kind;
  const picture = item.photo_url ? "<img src='" + esc(item.photo_url) + "' alt='Photo of " + esc(item.item_name) + "'>" : (item.kind === "surplus" ? "▤" : "♡");
  const facts = [
    ["Category", item.category],
    ["Quantity available", item.quantity + " " + item.unit],
    item.kind === "surplus" ? ["Condition", item.condition || "Not listed"] : ["Priority", item.priority || "Medium"],
    item.kind === "surplus" ? ["Pickup window", item.pickup_window || "Coordinate in chat"] : ["Needed by", niceDate(item.needed_by, false) || "Flexible"]
  ].map(function (entry) {
    return "<div class='detail-fact'><small>" + esc(entry[0]) + "</small><strong>" + esc(entry[1]) + "</strong></div>";
  }).join("");
  const owns = item.is_mine;
  const canRespond = item.kind === "surplus" || state.user.account_type === "organization";
  let actionForm = "";
  if (!owns && canRespond && item.status === "open") {
    const actionLabel = item.kind === "surplus" ? "Request supplies" : "Offer supplies";
    actionForm = "<form id='request-form' class='section-block'><input type='hidden' name='listing_id' value='" + item.id + "'><h3>" + actionLabel + "</h3>" +
      "<div class='form-grid'><div class='field'><label for='request-quantity'>Quantity</label><input id='request-quantity' name='quantity' type='number' min='1' max='" + esc(item.quantity) + "' value='1' required></div><div class='field'><label for='request-unit'>Unit</label><input id='request-unit' value='" + esc(item.unit) + "' disabled></div></div>" +
      "<div class='field'><label for='request-message'>" + (item.kind === "surplus" ? "Why does your group need this?" : "How can your organization meet this need?") + "</label><textarea id='request-message' name='message' maxlength='800' required placeholder='Share a short note with the other organization or person.'></textarea></div>" +
      "<button class='button button-primary button-block' type='submit'>" + actionLabel + "</button></form>";
  } else if (!owns && !canRespond && item.kind === "need") {
    actionForm = "<div class='safety-notice section-block'><strong>Organization accounts can offer supplies.</strong><br>Your individual account can receive supplies by requesting surplus listings.</div>";
  }
  const pending = owns && item.pending_requests && item.pending_requests.length ? "<section class='section-block'><div class='section-heading'><div><h2>Requests and offers</h2><p>Review them in arrival order.</p></div></div>" +
    item.pending_requests.map(function (request) {
      return "<div class='queue-item'><strong>" + esc(request.requester_name) + " · " + esc(request.quantity + " " + request.unit) + "</strong><p>" + esc(request.message) + " · " + esc(request.requester_city) + (request.is_first ? " · Next in queue" : "") + "</p><button class='button button-outline button-small' data-action='conversation-detail' data-id='" + esc(request.conversation_id) + "'>Open conversation</button></div>";
    }).join("") + "</section>" : "";
  const status = item.status === "open" ? "<span class='pill pill-green'>Open</span>" : "<span class='pill pill-gray'>" + esc(statusLabel(item.status)) + "</span>";
  $("#modal-root").innerHTML = "<div class='modal-backdrop' data-action='backdrop-close'><section class='modal-card modal-wide' role='dialog' aria-modal='true' aria-labelledby='listing-title'>" +
    "<header class='modal-head'><div><h2 id='listing-title'>" + esc(item.item_name) + "</h2><p>" + status + " · Posted by " + esc(item.owner_name) + " · " + esc(item.city) + "</p></div><button class='close-button' data-action='close-modal' aria-label='Close'>×</button></header>" +
    "<div class='modal-body'><div class='modal-photo'>" + picture + "</div><div class='detail-grid'>" + facts + "</div><p class='detail-description'>" + esc(item.details) + "</p>" +
    "<div class='listing-owner'><span class='owner-avatar'>" + esc(initials(item.owner_name)) + "</span><span class='owner-text'>" + esc(item.owner_name) + " · " + esc(timeAgo(item.created_at)) + " · " + esc(item.request_count) + " conversation" + (item.request_count === 1 ? "" : "s") + "</span></div>" +
    actionForm + pending + "</div></section></div>";
}

function openCreateListing(kind) {
  const org = state.user.account_type === "organization";
  kind = kind || (org ? "surplus" : "need");
  if (kind === "surplus" && !org) {
    showToast("Individual accounts can receive supplies. Organizations can post donations.", "error");
    return;
  }
  const kindControls = org ? "<div class='segmented listing-kind-switch'><button type='button' class='segment-button active' data-action='listing-kind' data-kind='surplus'>Give supplies</button><button type='button' class='segment-button' data-action='listing-kind' data-kind='need'>Post a need</button></div>" : "<div class='safety-notice'><strong>Individual account · recipient role</strong><br>You can post a need and request surplus. Organization accounts can also donate supplies.</div>";
  $("#modal-root").innerHTML = "<div class='modal-backdrop' data-action='backdrop-close'><section class='modal-card' role='dialog' aria-modal='true' aria-labelledby='create-title'>" +
    "<header class='modal-head'><div><h2 id='create-title'>Post a listing</h2><p>Share clear details so the right community can respond.</p></div><button class='close-button' data-action='close-modal' aria-label='Close'>×</button></header>" +
    "<div class='modal-body'><form id='listing-form' enctype='multipart/form-data'>" + kindControls +
    "<input type='hidden' name='kind' id='listing-kind' value='" + esc(kind) + "'>" +
    "<div class='field'><label for='listing-name'>Item or supply</label><input id='listing-name' name='item_name' maxlength='100' required placeholder='e.g. Winter coats, medical supplies'></div>" +
    "<div class='form-grid'><div class='field'><label for='listing-category'>Category</label><select id='listing-category' name='category' required>" + CATEGORIES.map(function (item) { return "<option>" + esc(item) + "</option>"; }).join("") + "</select></div>" +
    "<div class='field'><label for='listing-quantity'>Quantity</label><div class='quantity-input-row'><input id='listing-quantity' name='quantity' type='number' min='1' max='1000000' required placeholder='0'><select name='unit' aria-label='Unit'>" + UNITS.map(function (unit) { return "<option>" + esc(unit) + "</option>"; }).join("") + "</select></div></div></div>" +
    "<div id='supply-fields'><div class='form-grid'><div class='field'><label for='listing-condition'>Condition</label><select id='listing-condition' name='condition'><option>New</option><option>Like new</option><option>Used — good</option><option>Used — fair</option></select></div><div class='field'><label for='listing-expires'>Expiration date (optional)</label><input id='listing-expires' name='expires_on' type='date'></div></div><div class='field'><label for='pickup-window'>Pickup window (optional)</label><input id='pickup-window' name='pickup_window' maxlength='120' placeholder='e.g. Weekdays, 9 am–4 pm'></div></div>" +
    "<div id='need-fields' class='hidden'><div class='form-grid'><div class='field'><label for='listing-priority'>Priority</label><select id='listing-priority' name='priority'><option>Medium</option><option>Urgent</option><option>Low</option></select></div><div class='field'><label for='listing-needed-by'>Needed by (optional)</label><input id='listing-needed-by' name='needed_by' type='date'></div></div></div>" +
    "<div class='field'><label for='listing-details'>Details</label><textarea id='listing-details' name='details' maxlength='1200' required placeholder='Describe the item, size, intended use, or other useful details.'></textarea></div>" +
    "<div class='field'><label for='listing-photo'>Photo (optional)</label><input id='listing-photo' name='photo' type='file' accept='.png,.jpg,.jpeg,image/png,image/jpeg'><small class='field-help'>PNG or JPEG, up to 4 MB. Avoid photos that show faces or private information.</small></div>" +
    "<div class='safety-notice'><strong>Meet in a public place.</strong><br>Do not include a home address, personal phone number, or sensitive information in the listing.</div><button class='button button-primary button-block listing-submit' type='submit'>Publish listing</button></form></div></section></div>";
  updateListingKind(kind);
}

function updateListingKind(kind) {
  const input = $("#listing-kind");
  if (!input) return;
  input.value = kind;
  $("#supply-fields").classList.toggle("hidden", kind !== "surplus");
  $("#need-fields").classList.toggle("hidden", kind !== "need");
  $("#listing-condition").required = kind === "surplus";
  $("#listing-priority").required = kind === "need";
  $$(".listing-kind-switch .segment-button").forEach(function (button) {
    button.classList.toggle("active", button.dataset.kind === kind);
  });
}

function openConversation(id) {
  state.pickupOpen = false;
  state.nearbyPlaces = [];
  state.locationError = "";
  return loadConversation(id);
}

async function loadConversation(id) {
  try {
    const result = await api("/api/conversations/" + id);
    state.currentConversation = result.conversation;
    renderConversationModal(result.conversation);
    refreshBadges();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderConversationModal(conversation) {
  const messages = (conversation.messages || []).map(function (message) {
    const klass = message.is_system ? "system" : (message.is_mine ? "mine" : "");
    return "<div class='message-bubble " + klass + "'><p>" + esc(message.body) + "</p><small>" + (message.is_system ? "Hidaya · " : esc(message.sender_name) + " · ") + esc(niceDate(message.created_at, true)) + "</small></div>";
  }).join("");
  const requestLabel = conversation.kind === "surplus" ? "request" : "offer";
  let actions = "";
  if (conversation.can_decide) {
    if (conversation.is_first_request) {
      actions += "<button class='button button-primary button-small' data-action='decide' data-id='" + conversation.id + "' data-decision='accept'>Accept " + requestLabel + "</button>";
      actions += "<button class='button button-danger button-small' data-action='decide' data-id='" + conversation.id + "' data-decision='decline'>Decline</button>";
    } else {
      actions += "<div class='safety-notice'><strong>Next in the response queue</strong><br>Handle earlier requests first to keep the queue fair.</div>";
    }
  }
  if (conversation.status === "matched") {
    actions += "<button class='button button-primary button-small' data-action='open-pickup'>Choose a public pickup place</button>";
  }
  if (conversation.status === "pickup_set") {
    actions += "<button class='button button-primary button-small' data-action='mark-transfer' data-id='" + conversation.id + "'>Mark transfer complete</button>";
  }
  if (conversation.status === "transferred") actions += "<span class='pill pill-green'>Transfer completed</span>";
  if (conversation.status === "declined") actions += "<span class='pill pill-gray'>This conversation is closed</span>";
  const pickup = conversation.status === "pickup_set" ? "<div class='pickup-panel'><h3>Public pickup arranged</h3><p><strong>" + esc(conversation.place_name) + "</strong><br>" + esc(conversation.place_address) + "<br>" + esc(niceDate(conversation.pickup_when, true)) + "</p></div>" : "";
  const pickupForm = state.pickupOpen && conversation.status === "matched" ? pickupFormHtml() : "";
  const allowMessage = !["declined", "transferred"].includes(conversation.status);
  $("#modal-root").innerHTML = "<div class='modal-backdrop' data-action='backdrop-close'><section class='modal-card modal-wide' role='dialog' aria-modal='true' aria-labelledby='conversation-title'>" +
    "<header class='modal-head'><div class='conversation-modal-head'><div><h2 id='conversation-title'>" + esc(conversation.listing_name) + "</h2><p>" + esc(conversation.role === "giving" ? "You are giving" : "You are receiving") + " · with " + esc(conversation.other_name) + "</p></div><span class='status-pill status-" + esc(conversation.status) + "'>" + esc(statusLabel(conversation.status)) + "</span></div><button class='close-button' data-action='close-modal' aria-label='Close'>×</button></header>" +
    "<div class='modal-body'><div class='detail-grid'><div class='detail-fact'><small>Quantity</small><strong>" + esc(conversation.quantity + " " + conversation.unit) + "</strong></div><div class='detail-fact'><small>Other participant</small><strong>" + esc(conversation.other_name + " · " + conversation.other_city) + "</strong></div></div>" +
    "<div class='message-list'>" + (messages || "<div class='message-bubble system'><p>No messages yet.</p></div>") + "</div>" +
    (allowMessage ? "<form id='message-form' class='message-form'><input name='body' maxlength='1200' required placeholder='Write a message…' autocomplete='off'><button class='button button-primary button-small' type='submit'>Send</button></form>" : "") +
    pickup +
    (actions ? "<div class='conversation-actions'>" + actions + "</div>" : "") +
    pickupForm +
    "<p class='field-help'>Meet at a public, staffed place. Do not share home addresses or sensitive information.</p></div></section></div>";
  const messageList = $(".message-list");
  if (messageList) messageList.scrollTop = messageList.scrollHeight;
}

function pickupFormHtml() {
  return "<div class='pickup-panel'><h3>Choose where and when to meet</h3><div class='safety-notice pickup-safety'><strong>Meet in a public, staffed place.</strong><br>Hidaya suggests nearby parks, cafes, libraries, and community centers. Verify the venue is open and suitable. Do not meet at a home or share a home address.</div><p>Location is optional. If you tap the location button, your current coordinates are used once to find nearby public venues. Hidaya does not save them. The coordinates are sent to the Hidaya server and OpenStreetMap's place search.</p>" +
    "<button type='button' class='button button-outline button-small' data-action='find-places'>⌖ Find public places with my location</button>" +
    (state.locationError ? "<p class='no-location-note'>" + esc(state.locationError) + " You can still enter a public place below.</p>" : "") +
    (state.nearbyPlaces.length ? "<div class='place-results'>" + state.nearbyPlaces.map(function (place, index) {
      return "<label class='place-option'><input type='radio' name='nearby-place' value='" + index + "'><span><strong>" + esc(place.name) + " · " + esc(place.type) + "</strong><small>" + esc(place.address) + " · " + esc(place.distance_m) + " mi away</small></span></label>";
    }).join("") + "</div><div class='osm-attribution'>Place data © OpenStreetMap contributors</div>" : "") +
    "<form id='pickup-form' class='pickup-form'><div class='form-grid'><div class='field'><label for='place-type'>Public place type</label><select id='place-type' name='place_type'>" + PLACE_TYPES.map(function (type) { return "<option>" + esc(type) + "</option>"; }).join("") + "</select></div><div class='field'><label for='pickup-when'>Date and time</label><input id='pickup-when' name='pickup_when' type='datetime-local' required></div></div>" +
    "<div class='field'><label for='place-name'>Place name</label><input id='place-name' name='place_name' maxlength='160' required placeholder='e.g. Central Library front entrance'></div>" +
    "<div class='field'><label for='place-address'>Public address</label><input id='place-address' name='place_address' maxlength='240' required placeholder='Street, city'></div>" +
    "<button class='button button-primary button-block' type='submit'>Confirm public pickup</button></form></div>";
}

async function findNearbyPlaces() {
  state.locationError = "";
  if (!navigator.geolocation) {
    state.locationError = "Location is not available in this browser.";
    renderConversationModal(state.currentConversation);
    return;
  }
  showToast("Requesting your location for this search only.");
  navigator.geolocation.getCurrentPosition(async function (position) {
    try {
      const data = await api("/api/nearby-places", {
        method: "POST",
        body: {lat: position.coords.latitude, lon: position.coords.longitude}
      });
      state.nearbyPlaces = data.places || [];
      state.locationError = state.nearbyPlaces.length ? "" : "No named public places were found nearby.";
      renderConversationModal(state.currentConversation);
      if (state.nearbyPlaces.length) showToast("Nearby public places loaded.");
    } catch (error) {
      state.locationError = error.message;
      renderConversationModal(state.currentConversation);
    }
  }, function (error) {
    state.locationError = error.code === 1 ? "Location permission was declined." : "Your location could not be read.";
    renderConversationModal(state.currentConversation);
  }, {enableHighAccuracy: false, timeout: 12000, maximumAge: 0});
}

async function showNotifications() {
  try {
    await api("/api/notifications/read", {method: "POST", body: {}});
    const data = await api("/api/notifications");
    const cards = data.notifications.map(function (note) {
      return "<div class='notification-item " + (note.is_read ? "" : "unread") + "'><span class='owner-avatar'>✦</span><p>" + esc(note.body) + "<small>" + esc(niceDate(note.created_at, true)) + "</small></p>" +
        (note.link_id ? "<button class='button button-outline button-small' data-action='notification-link' data-id='" + esc(note.link_id) + "'>Open</button>" : "") + "</div>";
    }).join("");
    $("#modal-root").innerHTML = "<div class='modal-backdrop' data-action='backdrop-close'><section class='modal-card' role='dialog' aria-modal='true' aria-labelledby='notification-title'>" +
      "<header class='modal-head'><div><h2 id='notification-title'>Notifications</h2><p>Requests, replies, and pickup updates.</p></div><button class='close-button' data-action='close-modal' aria-label='Close'>×</button></header><div class='modal-body'>" +
      (cards ? "<div class='notification-list'>" + cards + "</div>" : emptyState("You're all caught up", "New request and conversation updates will show here.")) + "</div></section></div>";
    $("#notification-dot").classList.add("hidden");
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function submitForm(form) {
  const formData = new FormData(form);
  if (form.id === "signup-form") {
    const payload = Object.fromEntries(formData.entries());
    payload.safety_ack = formData.has("safety_ack");
    try {
      await api("/api/signup", {method: "POST", body: payload});
      await refreshSession();
      showToast("Your Hidaya account is ready.");
      setLoggedIn();
    } catch (error) { showToast(error.message, "error"); }
    return;
  }
  if (form.id === "signin-form") {
    try {
      await api("/api/login", {method: "POST", body: Object.fromEntries(formData.entries())});
      await refreshSession();
      showToast("Signed in.");
      setLoggedIn();
    } catch (error) { showToast(error.message, "error"); }
    return;
  }
  if (form.id === "listing-form") {
    const kind = formData.get("kind");
    try {
      const result = await api("/api/listings", {method: "POST", body: formData});
      closeModal();
      showToast("Your listing is live.");
      if (state.page === "profile") renderPage("profile");
      else if (state.page === "browse") renderPage("browse");
      else renderPage("home");
      if (result.listing) openListing(result.listing.id);
    } catch (error) { showToast(error.message, "error"); }
    return;
  }
  if (form.id === "request-form") {
    const listingId = formData.get("listing_id");
    try {
      const result = await api("/api/listings/" + listingId + "/requests", {
        method: "POST",
        body: {quantity: formData.get("quantity"), message: formData.get("message")}
      });
      closeModal();
      showToast("Your " + (state.requestKind === "need" ? "offer" : "request") + " was sent.");
      renderPage("conversations");
      openConversation(result.conversation_id);
    } catch (error) { showToast(error.message, "error"); }
    return;
  }
  if (form.id === "message-form") {
    const conversation = state.currentConversation;
    if (!conversation) return;
    try {
      await api("/api/conversations/" + conversation.id + "/messages", {method: "POST", body: {body: formData.get("body")}});
      await loadConversation(conversation.id);
    } catch (error) { showToast(error.message, "error"); }
    return;
  }
  if (form.id === "pickup-form") {
    const conversation = state.currentConversation;
    if (!conversation) return;
    const when = formData.get("pickup_when");
    try {
      await api("/api/conversations/" + conversation.id + "/pickup", {
        method: "POST",
        body: {
          place_type: formData.get("place_type"),
          place_name: formData.get("place_name"),
          place_address: formData.get("place_address"),
          pickup_when: new Date(when).toISOString()
        }
      });
      state.pickupOpen = false;
      await loadConversation(conversation.id);
      showToast("Public pickup scheduled.");
    } catch (error) { showToast(error.message, "error"); }
  }
}

async function decideRequest(id, decision) {
  try {
    await api("/api/conversations/" + id + "/decision", {method: "POST", body: {decision: decision}});
    showToast(decision === "accept" ? "Request accepted." : "Request declined.");
    await renderPage(state.page);
    await loadConversation(id);
  } catch (error) { showToast(error.message, "error"); }
}

async function markTransfer(id) {
  try {
    await api("/api/conversations/" + id + "/transfer", {method: "POST", body: {}});
    showToast("Transfer marked complete. Your Ripple impact has been updated.");
    await renderPage(state.page);
    await loadConversation(id);
  } catch (error) { showToast(error.message, "error"); }
}

async function toggleFavorite(id) {
  try {
    const result = await api("/api/listings/" + id + "/favorite", {method: "POST", body: {}});
    showToast(result.saved ? "Listing saved." : "Listing removed from saved.");
    renderPage(state.page);
  } catch (error) { showToast(error.message, "error"); }
}

async function closeListing(id) {
  if (!window.confirm("Close this listing? It will no longer appear in browse results.")) return;
  try {
    await api("/api/listings/" + id, {method: "DELETE"});
    showToast("Listing closed.");
    renderPage(state.page);
  } catch (error) { showToast(error.message, "error"); }
}

async function signOut() {
  try {
    await api("/api/logout", {method: "POST", body: {}});
    state.user = null;
    await refreshSession();
    setLoggedOut();
    showToast("Signed out.");
  } catch (error) { showToast(error.message, "error"); }
}

document.addEventListener("click", function (event) {
  const pageButton = event.target.closest("[data-page]");
  if (pageButton) {
    event.preventDefault();
    renderPage(pageButton.dataset.page);
    return;
  }
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const action = button.dataset.action;
  if (action === "open-signup") showAuth("signup", button.dataset.role);
  else if (action === "open-signin") showAuth("signin");
  else if (action === "back-welcome") { $("#auth-view").classList.add("hidden"); $("#welcome-view").classList.remove("hidden"); }
  else if (action === "switch-auth") showAuth(button.dataset.mode);
  else if (action === "go-browse") { state.browseKind = button.dataset.kind || "surplus"; renderPage("browse"); }
  else if (action === "home-category") { state.category = button.dataset.category || ""; state.browseKind = "surplus"; renderPage("browse"); }
  else if (action === "public-category") showAuth("signup", "person");
  else if (action === "directory-type") { state.directoryType = button.dataset.type || "all"; renderPage("directory"); }
  else if (action === "browse-kind") { state.browseKind = button.dataset.kind; state.category = ""; renderPage("browse"); }
  else if (action === "conversation-role") { state.conversationRole = button.dataset.role; renderPage("conversations"); }
  else if (action === "new-listing") openCreateListing(button.dataset.kind);
  else if (action === "listing-kind") updateListingKind(button.dataset.kind);
  else if (action === "listing-detail") openListing(button.dataset.id);
  else if (action === "conversation-detail") openConversation(button.dataset.id);
  else if (action === "close-modal") closeModal();
  else if (action === "backdrop-close" && event.target === button) closeModal();
  else if (action === "favorite") toggleFavorite(button.dataset.id);
  else if (action === "close-listing") closeListing(button.dataset.id);
  else if (action === "notifications") showNotifications();
  else if (action === "decide") decideRequest(button.dataset.id, button.dataset.decision);
  else if (action === "open-pickup") { state.pickupOpen = true; renderConversationModal(state.currentConversation); }
  else if (action === "find-places") findNearbyPlaces();
  else if (action === "mark-transfer") markTransfer(button.dataset.id);
  else if (action === "signout") signOut();
  else if (action === "retry-page") renderPage(state.page);
  else if (action === "notification-link") openConversation(button.dataset.id);
});

document.addEventListener("submit", function (event) {
  const form = event.target;
  if (!form.matches("form")) return;
  if (["signup-form", "signin-form", "listing-form", "request-form", "message-form", "pickup-form"].includes(form.id)) {
    event.preventDefault();
    submitForm(form);
  }
});

document.addEventListener("change", function (event) {
  if (event.target.name === "account_type") {
    syncSignupRole(event.target.value);
  }
  if (event.target.id === "category-filter") {
    state.category = event.target.value;
    renderPage("browse");
  }
  if (event.target.name === "nearby-place") {
    const place = state.nearbyPlaces[Number(event.target.value)];
    if (place) {
      $("#place-name").value = place.name;
      $("#place-address").value = place.address;
      $("#place-type").value = place.type;
    }
  }
});

document.addEventListener("input", function (event) {
  if (event.target.id === "browse-search") {
    window.clearTimeout(state.searchTimer);
    const caret = event.target.selectionStart;
    const value = event.target.value;
    state.searchTimer = window.setTimeout(function () {
      state.searchTerm = value;
      renderPage("browse").then(function () {
        const input = $("#browse-search");
        if (input) {
          input.focus();
          input.setSelectionRange(caret, caret);
        }
      });
    }, 450);
  }
  if (event.target.id === "directory-search") {
    window.clearTimeout(state.directoryTimer);
    const caret = event.target.selectionStart;
    const value = event.target.value;
    state.directoryTimer = window.setTimeout(function () {
      state.directoryQuery = value;
      renderPage("directory").then(function () {
        const input = $("#directory-search");
        if (input) {
          input.focus();
          input.setSelectionRange(caret, caret);
        }
      });
    }, 450);
  }
});

$("#global-search").addEventListener("keydown", function (event) {
  if (event.key === "Enter") {
    state.searchTerm = event.currentTarget.value.trim();
    state.browseKind = "surplus";
    renderPage("browse");
  }
});

document.addEventListener("keydown", function (event) {
  if (event.key === "Escape" && $("#modal-root").firstElementChild) closeModal();
});

window.addEventListener("beforeinstallprompt", function (event) {
  event.preventDefault();
  state.installPrompt = event;
});

/* Load the local shell first. The service worker intentionally never caches API responses. */
(async function startApp() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(function () {});
  try {
    await refreshSession();
    if (state.user) setLoggedIn();
    else loadPublicPreview();
  } catch (_error) {
    setLoggedOut();
  }
})();
