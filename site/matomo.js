// Audience measurement on the publisher's own Matomo, without cookies: no
// consent to ask (CNIL's exemption, the IP addresses being shortened by
// Matomo's own settings). The packages' downloads count as such.
var _paq = (window._paq = window._paq || []);
_paq.push(["disableCookies"]);
_paq.push(["addDownloadExtensions", "AppImage"]);
// Matomo's own list: query parameters that may carry personal data, never
// recorded with the address.
_paq.push([
  "setExcludedQueryParams",
  [
    "account", "accountnum", "address", "address1", "address2", "address3", "addressline1",
    "addressline2", "adres", "adresse", "adresse1", "adresse2", "adresse3", "adresse_email",
    "adresseemail", "adressepostale", "age", "alter", "auth", "authpw", "bic", "billingaddress",
    "billingaddress1", "billingaddress2", "calle", "cardnumber", "carte", "cartebancaire",
    "carteidentite", "cb", "cc", "ccc", "cccsc", "cccvc", "cccvv", "ccexpiry", "ccexpmonth",
    "ccexpyear", "ccname", "ccnumber", "cctype", "cell", "cellphone", "city", "civilite",
    "civilité", "cle", "clientid", "clientsecret", "clé", "codepostal", "company", "consumerkey",
    "consumersecret", "contrasenya", "contraseña", "courriel", "cp", "creditcard",
    "creditcardnumber", "cvc", "cvv", "datedenaissance", "dateexpiration", "datenaissance",
    "dateofbirth", "debitcard", "departement", "dirección", "dob", "domain", "département",
    "ebost", "email", "emailaddress", "emailadresse", "entreprise", "epos", "epost", "eposta",
    "exp", "expiration", "familyname", "firma", "firstname", "formlogin", "fullname", "gender",
    "genre", "geschlecht", "gst", "gstnumber", "handynummer", "hasło", "heslo", "iban",
    "ibanaccountnum", "ibanaccountnumber", "id", "identifiant", "identifier", "identitenationale",
    "indirizzo", "kartakredytowa", "kennwort", "keyconsumerkey", "keyconsumersecret", "konto",
    "kontonr", "kontonummer", "kredietkaart", "kreditkarte", "kreditkort", "lastname", "login",
    "mail", "mdp", "mobiili", "mobile", "mobilne", "mot_de_passe", "motdepasse", "nachname",
    "name", "nationalite", "nickname", "nom", "nomcomplet", "nomdefamille", "nomfamille", "nss",
    "numero_fiscal", "numerocarte", "numerocarteidentite", "numerocompte", "numerodecarte",
    "numerofiscal", "numeroidentite", "numeromobile", "numeropasseport", "numerosecuritesociale",
    "numerotelephone", "numerotva", "numfiscal", "numsecu", "numtva", "osoite", "parole", "pass",
    "passeport", "passord", "password", "passwort", "pasword", "paswort", "paword", "pays",
    "phone", "pin", "plz", "portable", "postalcode", "postcode", "postleitzahl", "prenom",
    "privatekey", "prénom", "publickey", "pw", "pwd", "pword", "pwrd", "questionsecrete",
    "region", "reponsesecrete", "rib", "rue", "secret", "secretclé", "secretq", "secretquestion",
    "securitesociale", "sexe", "shippingaddress", "shippingaddress1", "shippingaddress2",
    "signature", "siren", "siret", "socialsec", "socialsecuritynumber", "societe", "socsec",
    "sokak", "ssn", "steuernummer", "strasse", "street", "surname", "swift", "tax", "taxnumber",
    "tel", "telefon", "telefonnr", "telefonnummer", "telefono", "telephone", "titre", "token",
    "token_auth", "tokenauth", "tva", "téléphone", "ulica", "user", "username", "utilisateur",
    "vat", "vatnumber", "via", "ville", "voie", "vorname", "wachtwoord", "wagwoord",
    "webhooksecret", "website", "zip", "zipcode"
  ],
]);
_paq.push(["trackPageView"]);
_paq.push(["enableLinkTracking"]);
(() => {
  const server = "https://matomo.dataetic.fr/";
  _paq.push(["setTrackerUrl", server + "matomo.php"]);
  _paq.push(["setSiteId", "7"]);
  const script = document.createElement("script");
  script.async = true;
  script.src = server + "matomo.js";
  document.head.append(script);
})();
