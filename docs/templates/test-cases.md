# Checkout

| **1. CASE DETAILS** |  |  |  |  |
|---|---|---|---|---|
| **ID** | **Title** | **Coverage reference** | **Test type** | **Scenario type** |
| TC-001 | Submit an order | Checkout rule 1 | Functional | Positive |
| **2. SETUP** |  |  |  |  |
| **Prerequisites** | A signed-in buyer has one item in the cart |  |  |  |
| **Test data** | Product A &#124; B |  |  |  |
| **3. STEPS** | **Step action** | **Step expected result** |  |  |
| **1** | Open checkout | **Action only** |  |  |
| **2** | Submit the order | Confirmation is visible |  |  |
| **+** |  | The cart is empty |  |  |

| **1. CASE DETAILS** |  |  |  |  |
|---|---|---|---|---|
| **ID** | **Title** | **Coverage reference** | **Test type** | **Scenario type** |
| TC-002 | Reject an expired discount | Checkout rule 2 | Functional | Negative |
| **2. SETUP** |  |  |  |  |
| **Prerequisites** | A buyer has a cart with a subtotal of 20 USD |  |  |  |
| **Test data** | Discount code EXPIRED |  |  |  |
| **3. STEPS** | **Step action** | **Step expected result** |  |  |
| **1** | Open checkout | The subtotal is 20 USD |  |  |
| **2** | Enter EXPIRED and apply the discount | An expired-code message appears |  |  |
| **+** |  | The subtotal stays at 20 USD |  |  |
