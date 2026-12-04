"use strict";

/*
 * Demo sign-in. There is no authentication service yet, so this page only checks that the form
 * is filled in and sends the person to the screen for the role they picked. Nothing is sent or stored.
 */

const ROLE_HOME = { passenger: "/passenger/", driver: "/driver/", operations: "/results/" };
const form = document.querySelector("#signin-form");
const error = document.querySelector("#signin-error");
const guestLink = document.querySelector("#guest-link");
let role = "passenger";

TT.segmented(document.querySelector("#role-picker"), (value) => {
  role = value;
  guestLink.href = ROLE_HOME[role];
});

document.querySelector("#forgot").addEventListener("click", () => TT.toast("Password reset isn’t available in the demo.", "info"));

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const email = form.elements.email;
  const password = form.elements.password;
  error.textContent = "";
  if (!email.validity.valid) {
    error.textContent = "Enter an email address, like you@example.com.";
    email.focus();
    return;
  }
  if (password.value.length === 0) {
    error.textContent = "Enter a password. Any password works in the demo.";
    password.focus();
    return;
  }
  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  button.classList.add("is-loading");
  window.setTimeout(() => { window.location.href = ROLE_HOME[role]; }, TT.reduceMotion ? 0 : 450);
});
