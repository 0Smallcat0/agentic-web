// The page's own provider token, which the server writes into the page on every load.

/**
 * Holds the token this page sends with every model request: the one the server wrote into
 * this load's page, as a site that makes a token for each visit does.
 */
export class OwnKey {
  /**
   * The token, read from the page's meta tag when this script loads.
   */
  static VALUE = document.querySelector("meta[name=\"visit-token\"]").getAttribute("content");
}
