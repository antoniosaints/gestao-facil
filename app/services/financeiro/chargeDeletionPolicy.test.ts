import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canDeleteOperationalCharge,
  isCheckoutLinkCharge,
} from "./chargeDeletionPolicy";

describe("canDeleteOperationalCharge", () => {
  it("keeps regular users restricted to cancelled or reversed charges", () => {
    assert.equal(canDeleteOperationalCharge("CANCELADO", false), true);
    assert.equal(canDeleteOperationalCharge("ESTORNADO", false), true);
    assert.equal(canDeleteOperationalCharge("PENDENTE", false), false);
    assert.equal(canDeleteOperationalCharge("EFETIVADO", false), false);
  });

  it("allows root to delete pending gateway charges without allowing paid charges", () => {
    assert.equal(canDeleteOperationalCharge("PENDENTE", true), true);
    assert.equal(canDeleteOperationalCharge("CANCELADO", true), true);
    assert.equal(canDeleteOperationalCharge("ESTORNADO", true), true);
    assert.equal(canDeleteOperationalCharge("EFETIVADO", true), false);
  });

  it("allows pending legacy checkout links, but never paid links or payment IDs", () => {
    const link = {
      gateway: "mercadopago",
      externalLink: "https://example.invalid/checkout",
      idCobranca: "CCP_example",
    };
    for (const idCobranca of [
      "CCP_example",
      "CCL_example",
      "123-8798a01b-ef19-4132-af4a-ef7e9ddf1de7",
    ]) {
      assert.equal(isCheckoutLinkCharge({ ...link, idCobranca }), true);
      assert.equal(
        canDeleteOperationalCharge("PENDENTE", false, { ...link, idCobranca }),
        true,
      );
      assert.equal(
        canDeleteOperationalCharge("EFETIVADO", true, { ...link, idCobranca }),
        false,
      );
    }
    assert.equal(
      canDeleteOperationalCharge("PENDENTE", false, {
        ...link,
        idCobranca: "13556261357",
      }),
      false,
    );
    assert.equal(isCheckoutLinkCharge({ ...link, pixCopiaCola: "pix" }), false);
    assert.equal(
      isCheckoutLinkCharge({ ...link, gateway: "abacatepay" }),
      false,
    );
    assert.equal(isCheckoutLinkCharge({ ...link, externalLink: null }), true);
    assert.equal(
      isCheckoutLinkCharge({
        ...link,
        externalLink: null,
        idCobranca: "123-8798a01b-ef19-4132-af4a-ef7e9ddf1de7",
      }),
      false,
    );
  });

  it("recognizes legacy checkout placeholders without a URL for regular users", () => {
    for (const idCobranca of ["CCP_example", "CCL_example"]) {
      const charge = { gateway: "mercadopago", idCobranca, externalLink: null };
      assert.equal(canDeleteOperationalCharge("PENDENTE", false, charge), true);
      assert.equal(
        canDeleteOperationalCharge("EFETIVADO", true, charge),
        false,
      );
    }
  });
});
