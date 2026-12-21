const form = document.querySelector("form");
form?.addEventListener("submit", () => {
  const button = form.querySelector("button");
  button.disabled = true;
  button.textContent = "Opening secure checkout…";
});
if (document.getElementById("payment-pending"))
  setTimeout(() => location.reload(), 5000);
